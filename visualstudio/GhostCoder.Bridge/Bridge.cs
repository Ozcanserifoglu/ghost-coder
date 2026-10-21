using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Bridge
{
    /// <summary>
    /// Routes MCP calls from an agent to the right editor window. Same behavior as src/bridge.js.
    ///
    /// Each editor window (Visual Studio or the VS Code family) runs a local HTTP MCP server and writes
    /// ~/.ghost-coder/windows/&lt;id&gt;.json: { pid, port, token, folders: [absolute paths], updatedAt }.
    /// The agent's config can only name a command, not that per-window address, so it launches this bridge.
    /// </summary>
    internal sealed class Bridge
    {
        /// <summary>Sent with every forwarded call so the editor can show and count the agent by name.</summary>
        internal const string ClientHeader = "X-Ghost-Client";
        private const int MaxClientNameLength = 64;

        private static readonly HttpClient Http = new HttpClient(new HttpClientHandler { UseProxy = false })
        {
            Timeout = TimeSpan.FromSeconds(60),
        };

        private readonly string _windowsDir;
        private readonly string _toolsFile;
        private string? _clientName;

        static Bridge()
        {
            // .NET Framework sends "Expect: 100-continue" on POST by default: an extra round trip for nothing.
            Http.DefaultRequestHeaders.ExpectContinue = false;
        }

        public Bridge(string home)
        {
            _windowsDir = Path.Combine(home, "windows");
            _toolsFile = Path.Combine(home, "tools.json");
        }

        public static string DefaultHome() =>
            Environment.GetEnvironmentVariable("GHOST_CODER_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ghost-coder");

        public async Task<JObject?> HandleAsync(JObject? m)
        {
            if (m == null || m.Value<string>("jsonrpc") != "2.0") return null;
            var id = m["id"];
            if (id == null || id.Type == JTokenType.Null) return null; // notification

            var p = m["params"] as JObject ?? new JObject();
            switch (m.Value<string>("method"))
            {
                case "initialize":
                    // The display title if the agent gives one (e.g. "Claude Code"), else its id (e.g. "codex-mcp-client").
                    var clientInfo = p["clientInfo"] as JObject;
                    _clientName = CleanClientName(clientInfo?["title"]?.Type == JTokenType.String ? clientInfo.Value<string>("title") : null)
                        ?? CleanClientName(clientInfo?["name"]?.Type == JTokenType.String ? clientInfo.Value<string>("name") : null);
                    return Reply(id, new JObject
                    {
                        ["protocolVersion"] = p["protocolVersion"]?.ToString() ?? "2025-03-26",
                        ["capabilities"] = new JObject { ["tools"] = new JObject { ["listChanged"] = false } },
                        ["serverInfo"] = new JObject { ["name"] = "ghost-coder", ["version"] = "1" },
                        ["instructions"] = "Use ghost_coder_start instead of editing files: the user types the solution themselves.",
                    });
                case "ping":
                    return Reply(id, new JObject());
                case "tools/list":
                    return Reply(id, new JObject { ["tools"] = Tools() });
                case "tools/call":
                    return Reply(id, await CallToolAsync(p["name"]?.ToString() ?? string.Empty, p["arguments"] as JObject));
                default:
                    return new JObject
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = id,
                        ["error"] = new JObject { ["code"] = -32601, ["message"] = $"Method not found: {m["method"]}" },
                    };
            }
        }

        private static JObject Reply(JToken id, JObject result) =>
            new JObject { ["jsonrpc"] = "2.0", ["id"] = id, ["result"] = result };

        /// <summary>The agent names itself in initialize; untrusted, so keep it short and printable.</summary>
        private static string? CleanClientName(string? name)
        {
            if (string.IsNullOrWhiteSpace(name)) return null;
            var sb = new StringBuilder();
            foreach (char c in name!.Trim())
            {
                if (sb.Length >= MaxClientNameLength) break;
                if (!char.IsControl(c)) sb.Append(c);
            }
            return sb.Length > 0 ? sb.ToString() : null;
        }

        #region Windows

        private sealed class Window
        {
            public int Pid;
            public int Port;
            public string Token = string.Empty;
            public string[] Folders = new string[0];
            public long UpdatedAt;
        }

        private List<Window> Windows()
        {
            string[] files;
            try
            {
                files = Directory.GetFiles(_windowsDir, "*.json");
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return new List<Window>();
            }

            var result = new List<Window>();
            foreach (string file in files)
            {
                try
                {
                    var j = JObject.Parse(File.ReadAllText(file, Encoding.UTF8));
                    var w = new Window
                    {
                        Pid = j.Value<int?>("pid") ?? 0,
                        Port = j.Value<int?>("port") ?? 0,
                        Token = j.Value<string>("token") ?? string.Empty,
                        Folders = (j["folders"] as JArray)?.Select(f => f.ToString()).Where(f => f.Length > 0).ToArray() ?? new string[0],
                        UpdatedAt = j.Value<long?>("updatedAt") ?? 0,
                    };
                    if (w.Port > 0 && w.Token.Length > 0 && (w.Pid == 0 || Alive(w.Pid))) result.Add(w);
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is JsonException || ex is FormatException || ex is OverflowException || ex is InvalidCastException)
                {
                    // Half-written or stale file.
                }
            }
            return result.OrderByDescending(w => w.UpdatedAt).ToList();
        }

        private static bool Alive(int pid)
        {
            try
            {
                using var p = Process.GetProcessById(pid);
                return !p.HasExited;
            }
            catch (ArgumentException)
            {
                return false; // not running
            }
            catch (Exception ex) when (ex is InvalidOperationException || ex is System.ComponentModel.Win32Exception)
            {
                return true; // exists but we may not inspect it (like EPERM in the JS bridge)
            }
        }

        /// <summary>Full path, case-insensitive (Windows only), without a trailing separator; null if not a valid path.</summary>
        private static string? Norm(string path)
        {
            try
            {
                return Path.GetFullPath(path).TrimEnd('\\', '/').ToLowerInvariant();
            }
            catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException || ex is System.Security.SecurityException)
            {
                return null;
            }
        }

        /// <summary>Picks the window that has projectRoot open (deepest matching folder wins).</summary>
        private static Window? WindowFor(List<Window> ws, string projectRoot)
        {
            string? want = Norm(projectRoot);
            if (want == null) return null;
            Window? best = null;
            int bestLen = -1;
            foreach (var w in ws)
            {
                foreach (string f in w.Folders)
                {
                    string? n = Norm(f);
                    if (n == null) continue;
                    bool match = want == n
                        || want.StartsWith(n + "\\", StringComparison.Ordinal)
                        || n.StartsWith(want + "\\", StringComparison.Ordinal);
                    if (match && n.Length > bestLen)
                    {
                        best = w;
                        bestLen = n.Length;
                    }
                }
            }
            return best;
        }

        private static string ListFolders(List<Window> ws) =>
            string.Join("; ", ws.Select(w => w.Folders.Length > 0 ? string.Join(", ", w.Folders) : "(no folder)"));

        #endregion

        #region Tools

        private JArray Tools()
        {
            try
            {
                if (JToken.Parse(File.ReadAllText(_toolsFile, Encoding.UTF8)) is JArray fromEditor) return fromEditor;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is JsonException)
            {
                // No editor has written it yet: use the copy built into the bridge.
            }
            return (JArray)EmbeddedTools.Value.DeepClone();
        }

        private static readonly Lazy<JArray> EmbeddedTools = new Lazy<JArray>(() =>
        {
            using var stream = typeof(Bridge).Assembly.GetManifestResourceStream("GhostCoder.tools.json")
                ?? throw new InvalidOperationException("Embedded resource GhostCoder.tools.json is missing.");
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return JArray.Parse(reader.ReadToEnd());
        });

        private static JObject TextResult(string text, bool isError = false) => new JObject
        {
            ["content"] = new JArray { new JObject { ["type"] = "text", ["text"] = text } },
            ["isError"] = isError,
        };

        private async Task<JObject> CallToolAsync(string name, JObject? args)
        {
            args ??= new JObject();
            string? projectRoot = args["project_root"]?.Type == JTokenType.String ? args.Value<string>("project_root") : null;
            if (string.IsNullOrEmpty(projectRoot)) projectRoot = null;

            var ws = Windows();
            if (ws.Count == 0)
            {
                return TextResult("Ghost Coder is not running in any editor window. Ask the user to open the project in an editor "
                    + "with Ghost Coder (in VS Code or Cursor, turn on \"Ghost Agent\" in the status bar), then try again. Do not edit files yourself.", true);
            }

            if (name == "ghost_coder_status")
            {
                // Prefer a window with a session in progress, else the most recently active one.
                var targets = projectRoot != null ? new[] { WindowFor(ws, projectRoot) }.Where(w => w != null).Cast<Window>().ToList() : ws;
                JObject? fallback = null;
                foreach (var w in targets)
                {
                    try
                    {
                        var r = await RpcToWindowAsync(w, name, args);
                        string text = (r["content"] as JArray)?.FirstOrDefault()?["text"]?.ToString() ?? string.Empty;
                        if (text.Contains("\"in_progress\"")) return r;
                        fallback ??= r;
                    }
                    catch (BridgeException)
                    {
                        // Window went away.
                    }
                }
                return fallback ?? TextResult("No reachable Ghost Coder window.", true);
            }

            Window? target = projectRoot != null ? WindowFor(ws, projectRoot) : ws.Count == 1 ? ws[0] : null;
            if (target == null)
            {
                return TextResult(projectRoot != null
                    ? $"No editor window with Ghost Coder has {projectRoot} open. Open windows: {ListFolders(ws)}. Ask the user to open that project and try again."
                    : $"Several editor windows run Ghost Coder; set \"project_root\" to the absolute workspace path. Open windows: {ListFolders(ws)}.", true);
            }

            try
            {
                return await RpcToWindowAsync(target, name, args);
            }
            catch (BridgeException ex)
            {
                return TextResult($"Could not reach the Ghost Coder window for {string.Join(", ", target.Folders)} ({ex.Message}). "
                    + "Ask the user to restart Ghost Coder in that editor window, then try again. Do not edit files yourself.", true);
            }
        }

        private sealed class BridgeException : Exception
        {
            public BridgeException(string message) : base(message) { }
        }

        private async Task<JObject> RpcToWindowAsync(Window w, string name, JObject args)
        {
            var body = new JObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = 1,
                ["method"] = "tools/call",
                ["params"] = new JObject { ["name"] = name, ["arguments"] = args },
            };
            using var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{w.Port}/mcp/{w.Token}")
            {
                Content = new StringContent(body.ToString(Formatting.None), new UTF8Encoding(false), "application/json"),
            };
            // Percent-encoded: header values must be ASCII, agent names need not be.
            if (_clientName != null) req.Headers.TryAddWithoutValidation(ClientHeader, Uri.EscapeDataString(_clientName));

            string text;
            int status;
            try
            {
                using var res = await Http.SendAsync(req).ConfigureAwait(false);
                status = (int)res.StatusCode;
                text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            }
            catch (TaskCanceledException)
            {
                throw new BridgeException("timeout");
            }
            catch (HttpRequestException ex)
            {
                throw new BridgeException(ex.InnerException?.Message ?? ex.Message);
            }

            JObject j;
            try
            {
                j = JObject.Parse(text);
            }
            catch (JsonException)
            {
                throw new BridgeException($"bad response from window (HTTP {status})");
            }
            if (j["error"] is JObject err) throw new BridgeException(err["message"]?.ToString() ?? "error");
            return j["result"] as JObject ?? throw new BridgeException($"bad response from window (HTTP {status})");
        }

        #endregion
    }
}
