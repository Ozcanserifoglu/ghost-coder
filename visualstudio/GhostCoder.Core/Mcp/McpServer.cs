using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Mcp
{
    public class McpToolCallResult
    {
        public string Text { get; set; } = string.Empty;
        public bool IsError { get; set; }

        public McpToolCallResult(string text, bool isError = false)
        {
            Text = text;
            IsError = isError;
        }
    }

    public delegate Task<McpToolCallResult> McpToolHandler(JObject arguments);

    /// <summary>Who made a tool call.</summary>
    public class McpCallInfo
    {
        /// <summary>
        /// The agent's own name (MCP clientInfo.name, e.g. "claude-code"), sent by the Ghost Coder bridge in the
        /// X-Ghost-Client header; null when the agent connected directly or did not name itself.
        /// </summary>
        public string? Client { get; }

        public McpCallInfo(string? client)
        {
            Client = client;
        }
    }

    public class McpServer : IDisposable
    {
        /// <summary>Header the bridge adds to forwarded calls: the agent's name, percent-encoded.</summary>
        public const string ClientHeader = "X-Ghost-Client";
        private const int MaxClientNameLength = 64;
        private const int MaxBodyBytes = 5 * 1024 * 1024;
        private const int MaxPortRetries = 5;

        private HttpListener? _listener;
        private CancellationTokenSource? _cts;
        private Task? _listenTask;
        private readonly Dictionary<string, Func<JObject, McpCallInfo, Task<McpToolCallResult>>> _handlers =
            new Dictionary<string, Func<JObject, McpCallInfo, Task<McpToolCallResult>>>(StringComparer.OrdinalIgnoreCase);

        public string Token { get; }
        public int Port { get; private set; }
        public string Name { get; }
        public string Version { get; }
        public bool IsRunning => _listener != null && _listener.IsListening;

        public event Action<string>? LogMessage;

        public McpServer(string? token = null, int port = 0, string name = "ghost-coder", string version = "0.6.1")
        {
            Token = !string.IsNullOrEmpty(token) ? token! : Guid.NewGuid().ToString("N");
            Port = port;
            Name = name;
            Version = version;
        }

        public void RegisterTool(string name, McpToolHandler handler)
        {
            _handlers[name] = (args, _) => handler(args);
        }

        public void RegisterTool(string name, Func<JObject, McpCallInfo, Task<McpToolCallResult>> handler)
        {
            _handlers[name] = handler;
        }

        /// <summary>
        /// Decodes the X-Ghost-Client header. The value comes from the agent, so it is untrusted: control characters
        /// are dropped and it is cut to 64 characters. Null if missing, empty or not valid percent-encoding.
        /// </summary>
        public static string? ClientFromHeader(string? header)
        {
            if (string.IsNullOrWhiteSpace(header)) return null;
            string decoded;
            try
            {
                decoded = Uri.UnescapeDataString(header!.Trim());
            }
            catch (UriFormatException)
            {
                return null;
            }

            var sb = new StringBuilder();
            foreach (char c in decoded.Trim())
            {
                if (sb.Length >= MaxClientNameLength) break;
                if (!char.IsControl(c)) sb.Append(c);
            }
            string name = sb.ToString().Trim();
            return name.Length > 0 ? name : null;
        }

        public void Start()
        {
            if (IsRunning) return;

            bool dynamicPort = Port == 0;
            int attempts = dynamicPort ? MaxPortRetries : 1;
            HttpListenerException? lastEx = null;

            for (int attempt = 0; attempt < attempts; attempt++)
            {
                HttpListener? listener = null;
                try
                {
                    if (dynamicPort)
                    {
                        var tcpListener = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
                        tcpListener.Start();
                        Port = ((IPEndPoint)tcpListener.LocalEndpoint).Port;
                        tcpListener.Stop();
                    }

                    listener = new HttpListener();
                    string prefix = $"http://127.0.0.1:{Port}/";
                    listener.Prefixes.Add(prefix);
                    listener.Start();

                    _cts = new CancellationTokenSource();
                    _listener = listener;
                    LogMessage?.Invoke($"Ghost Coder MCP Server started at {prefix}mcp/<redacted>");
                    _listenTask = Task.Run(() => ListenLoopAsync(_cts.Token));
                    return;
                }
                catch (HttpListenerException ex) when (dynamicPort && attempt + 1 < attempts)
                {
                    lastEx = ex;
                    try { listener?.Close(); } catch { }
                    Port = 0;
                }
                catch
                {
                    try { listener?.Close(); } catch { }
                    throw;
                }
            }

            if (lastEx != null) throw lastEx;
        }

        public void Stop()
        {
            try
            {
                _cts?.Cancel();
                if (_listener != null && _listener.IsListening)
                {
                    _listener.Stop();
                    _listener.Close();
                }
            }
            catch { }
            finally
            {
                _listener = null;
            }
        }

        private async Task ListenLoopAsync(CancellationToken ct)
        {
            while (!ct.IsCancellationRequested && _listener != null && _listener.IsListening)
            {
                try
                {
                    var context = await _listener.GetContextAsync();
                    _ = Task.Run(() => HandleRequestAsync(context), ct);
                }
                catch (HttpListenerException)
                {
                    break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    LogMessage?.Invoke($"MCP listener error: {ex.Message}");
                }
            }
        }

        private async Task HandleRequestAsync(HttpListenerContext ctx)
        {
            var req = ctx.Request;
            var res = ctx.Response;

            try
            {
                res.Headers.Add("X-Content-Type-Options", "nosniff");
                res.Headers.Add("Cache-Control", "no-store");

                string rawPath = (req.Url?.AbsolutePath ?? string.Empty).TrimEnd('/');
                string expectedPath = $"/mcp/{Token}".TrimEnd('/');

                if (!FixedTimeEquals(rawPath, expectedPath))
                {
                    res.StatusCode = (int)HttpStatusCode.NotFound;
                    res.Close();
                    return;
                }

                if (req.HttpMethod == "GET")
                {
                    res.Headers.Add("Allow", "POST");
                    res.StatusCode = (int)HttpStatusCode.MethodNotAllowed;
                    res.Close();
                    return;
                }

                if (req.HttpMethod == "DELETE")
                {
                    res.StatusCode = (int)HttpStatusCode.OK;
                    res.Close();
                    return;
                }

                if (req.HttpMethod != "POST")
                {
                    res.Headers.Add("Allow", "POST");
                    res.StatusCode = (int)HttpStatusCode.MethodNotAllowed;
                    res.Close();
                    return;
                }

                var call = new McpCallInfo(ClientFromHeader(req.Headers[ClientHeader]));

                var (tooLarge, body) = await ReadBodyWithLimitAsync(req.InputStream, req.ContentEncoding ?? Encoding.UTF8, MaxBodyBytes);
                if (tooLarge)
                {
                    res.StatusCode = (int)HttpStatusCode.RequestEntityTooLarge;
                    res.Close();
                    return;
                }

                JToken token;
                try
                {
                    token = JToken.Parse(body);
                }
                catch
                {
                    await SendJsonAsync(res, 400, RpcError(null, -32700, "Parse error"));
                    return;
                }

                if (token is JArray batch)
                {
                    var results = new JArray();
                    foreach (var item in batch)
                    {
                        if (item is JObject single)
                        {
                            var r = await ProcessMessageAsync(single, call);
                            if (r != null) results.Add(r);
                        }
                    }

                    if (results.Count == 0)
                    {
                        res.StatusCode = (int)HttpStatusCode.Accepted;
                        res.Close();
                        return;
                    }

                    await SendJsonAsync(res, 200, results);
                }
                else if (token is JObject single)
                {
                    var r = await ProcessMessageAsync(single, call);
                    if (r == null)
                    {
                        res.StatusCode = (int)HttpStatusCode.Accepted;
                        res.Close();
                        return;
                    }

                    bool isInit = single["method"]?.ToString() == "initialize";
                    if (isInit)
                    {
                        res.Headers.Add("Mcp-Session-Id", Guid.NewGuid().ToString());
                    }

                    await SendJsonAsync(res, 200, r);
                }
                else
                {
                    await SendJsonAsync(res, 400, RpcError(null, -32600, "Invalid Request"));
                }
            }
            catch (Exception ex)
            {
                try
                {
                    await SendJsonAsync(res, 500, RpcError(null, -32603, ex.Message));
                }
                catch { }
            }
        }

        private async Task<JObject?> ProcessMessageAsync(JObject m, McpCallInfo call)
        {
            if (m["jsonrpc"]?.ToString() != "2.0")
            {
                return RpcError(null, -32600, "Invalid Request");
            }

            var id = m["id"];
            if (id == null || id.Type == JTokenType.Null)
            {
                // Notification, no reply expected
                return null;
            }

            string method = m["method"]?.ToString() ?? string.Empty;
            var @params = m["params"] as JObject ?? new JObject();

            switch (method)
            {
                case "initialize":
                    string protoVer = @params["protocolVersion"]?.ToString() ?? "2025-03-26";
                    return new JObject
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = id,
                        ["result"] = new JObject
                        {
                            ["protocolVersion"] = protoVer,
                            ["capabilities"] = new JObject
                            {
                                ["tools"] = new JObject { ["listChanged"] = false }
                            },
                            ["serverInfo"] = new JObject
                            {
                                ["name"] = Name,
                                ["version"] = Version
                            },
                            ["instructions"] = "Use ghost_coder_start instead of editing files: the user types the solution themselves."
                        }
                    };

                case "ping":
                    return new JObject
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = id,
                        ["result"] = new JObject()
                    };

                case "tools/list":
                    return new JObject
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = id,
                        ["result"] = new JObject
                        {
                            ["tools"] = GetToolDefinitions()
                        }
                    };

                case "tools/call":
                    string toolName = @params["name"]?.ToString() ?? string.Empty;
                    var toolArgs = @params["arguments"] as JObject ?? new JObject();

                    if (!_handlers.TryGetValue(toolName, out var handler))
                    {
                        return RpcError(id, -32602, $"Unknown tool: {toolName}");
                    }

                    McpToolCallResult callResult;
                    try
                    {
                        callResult = await handler(toolArgs, call);
                    }
                    catch (Exception ex)
                    {
                        callResult = new McpToolCallResult($"Error: {ex.Message}", true);
                    }

                    return new JObject
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = id,
                        ["result"] = new JObject
                        {
                            ["content"] = new JArray
                            {
                                new JObject
                                {
                                    ["type"] = "text",
                                    ["text"] = callResult.Text
                                }
                            },
                            ["isError"] = callResult.IsError
                        }
                    };

                default:
                    return RpcError(id, -32601, $"Method not found: {method}");
            }
        }

        private const string ToolsResourceName = "GhostCoder.tools.json";
        private static readonly Lazy<JArray> SharedTools = new Lazy<JArray>(LoadToolDefinitions);

        /// <summary>
        /// The MCP tool definitions from shared/tools.json (embedded), the same list the VS Code extension serves.
        /// Returns a copy, so callers may modify or attach it.
        /// </summary>
        public static JArray GetToolDefinitions() => (JArray)SharedTools.Value.DeepClone();

        private static JArray LoadToolDefinitions()
        {
            using var stream = typeof(McpServer).Assembly.GetManifestResourceStream(ToolsResourceName)
                ?? throw new InvalidOperationException($"Embedded resource {ToolsResourceName} is missing.");
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return JArray.Parse(reader.ReadToEnd());
        }

        private static JObject RpcError(JToken? id, int code, string message)
        {
            return new JObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = id,
                ["error"] = new JObject
                {
                    ["code"] = code,
                    ["message"] = message
                }
            };
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            byte[] ba = Encoding.UTF8.GetBytes(a);
            byte[] bb = Encoding.UTF8.GetBytes(b);
            if (ba.Length != bb.Length) return false;
            int diff = 0;
            for (int i = 0; i < ba.Length; i++) diff |= ba[i] ^ bb[i];
            return diff == 0;
        }

        private static async Task<(bool TooLarge, string Body)> ReadBodyWithLimitAsync(Stream input, Encoding encoding, int maxBytes)
        {
            using var ms = new MemoryStream();
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = await input.ReadAsync(buffer, 0, buffer.Length)) > 0)
            {
                total += read;
                if (total > maxBytes) return (true, string.Empty);
                ms.Write(buffer, 0, read);
            }
            return (false, encoding.GetString(ms.GetBuffer(), 0, (int)ms.Length));
        }

        private static async Task SendJsonAsync(HttpListenerResponse res, int statusCode, JToken data)
        {
            res.StatusCode = statusCode;
            res.ContentType = "application/json";
            byte[] bytes = Encoding.UTF8.GetBytes(data.ToString(Formatting.None));
            res.ContentLength64 = bytes.Length;
            await res.OutputStream.WriteAsync(bytes, 0, bytes.Length);
            res.Close();
        }

        public void Dispose()
        {
            Stop();
        }
    }
}
