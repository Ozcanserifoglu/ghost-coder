using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
using GhostCoder.Core.Mcp;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    /// <summary>
    /// GhostCoder.Bridge.exe end to end (C# twin of test/bridge.test.js): the bridge runs as a separate process, the way
    /// an agent launches it, and talks over stdio; editor windows are real McpServer instances registered in a temp
    /// GHOST_CODER_HOME.
    /// </summary>
    [TestClass]
    public class BridgeTests
    {
        private string _home = string.Empty;
        private readonly List<McpServer> _servers = new List<McpServer>();
        private readonly List<BridgeProcess> _bridges = new List<BridgeProcess>();

        [TestInitialize]
        public void Setup()
        {
            _home = Path.Combine(Path.GetTempPath(), "gc-bridge-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Path.Combine(_home, "windows"));
        }

        [TestCleanup]
        public void Cleanup()
        {
            foreach (var b in _bridges) b.Dispose();
            foreach (var s in _servers) s.Dispose();
            try { Directory.Delete(_home, true); } catch (IOException) { }
        }

        internal static string BridgeExe()
        {
            // Tests run from GhostCoder.Tests\bin\<Configuration>\net8.0\; the bridge builds next to it.
            var output = new DirectoryInfo(AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar));
            string configuration = output.Parent!.Name;
            string exe = Path.GetFullPath(Path.Combine(output.FullName, "..", "..", "..", "..",
                "GhostCoder.Bridge", "bin", configuration, "net472", "GhostCoder.Bridge.exe"));
            Assert.IsTrue(File.Exists(exe), $"bridge not built: {exe}");
            return exe;
        }

        private BridgeProcess StartBridge()
        {
            var b = new BridgeProcess(BridgeExe(), _home);
            _bridges.Add(b);
            return b;
        }

        /// <summary>A fake editor window: an MCP server with the given handlers, registered under windows\.</summary>
        private McpServer Window(string id, string[] folders, long updatedAt,
            Func<JObject, McpCallInfo, Task<McpToolCallResult>> start,
            Func<JObject, McpCallInfo, Task<McpToolCallResult>>? status = null)
        {
            var server = new McpServer();
            server.RegisterTool("ghost_coder_start", start);
            server.RegisterTool("ghost_coder_status", status ?? ((a, c) => Task.FromResult(new McpToolCallResult("{\"state\":\"idle\"}"))));
            server.Start();
            _servers.Add(server);
            Register(id, Environment.ProcessId, server.Port, server.Token, folders, updatedAt);
            return server;
        }

        private void Register(string id, int pid, int port, string token, string[] folders, long updatedAt)
        {
            var data = new JObject
            {
                ["pid"] = pid,
                ["port"] = port,
                ["token"] = token,
                ["folders"] = new JArray(folders),
                ["updatedAt"] = updatedAt,
            };
            File.WriteAllText(Path.Combine(_home, "windows", id + ".json"), data.ToString());
        }

        private static Task<McpToolCallResult> Answer(string text) => Task.FromResult(new McpToolCallResult(text));

        private static string Text(JObject reply) => reply["result"]!["content"]![0]!["text"]!.ToString();
        private static bool IsError(JObject reply) => reply["result"]!["isError"]!.Value<bool>();

        private static JObject Start(string? projectRoot, string extra = "x")
        {
            var args = new JObject { ["summary"] = extra, ["steps"] = new JArray() };
            if (projectRoot != null) args["project_root"] = projectRoot;
            return new JObject { ["name"] = "ghost_coder_start", ["arguments"] = args };
        }

        [TestMethod]
        public async Task Protocol_InitializeToolsListAndErrors()
        {
            var b = StartBridge();

            var init = await b.Rpc("initialize", new JObject { ["protocolVersion"] = "2025-06-18", ["clientInfo"] = new JObject { ["name"] = "test" } });
            Assert.AreEqual("ghost-coder", init["result"]!["serverInfo"]!["name"]!.ToString());
            Assert.AreEqual("2025-06-18", init["result"]!["protocolVersion"]!.ToString());

            // No editor wrote tools.json yet: the bridge's built-in copy of shared/tools.json.
            var list = await b.Rpc("tools/list", new JObject());
            CollectionAssert.AreEqual(new[] { "ghost_coder_start", "ghost_coder_status" },
                list["result"]!["tools"]!.Select(t => t["name"]!.ToString()).ToArray());

            // A notification gets no answer: the next line read is the ping's.
            b.Send(new JObject { ["jsonrpc"] = "2.0", ["method"] = "notifications/initialized" });
            var ping = await b.Rpc("ping", new JObject());
            Assert.IsNotNull(ping["result"]);

            var unknown = await b.Rpc("resources/list", new JObject());
            Assert.AreEqual(-32601, unknown["error"]!["code"]!.Value<int>());

            b.SendRaw("this is not json");
            var parseError = await b.NextUnmatched();
            Assert.AreEqual(-32700, parseError["error"]!["code"]!.Value<int>());

            // Batch: one array answer for the requests in it.
            b.SendRaw("[{\"jsonrpc\":\"2.0\",\"id\":\"a\",\"method\":\"ping\"},{\"jsonrpc\":\"2.0\",\"method\":\"notifications/x\"},{\"jsonrpc\":\"2.0\",\"id\":\"b\",\"method\":\"ping\"}]");
            var batch = await b.NextUnmatched();
            Assert.AreEqual("a,b", string.Join(",", ((JArray)batch["batch"]!).Select(r => r["id"]!.ToString())));
        }

        [TestMethod]
        public async Task ToolsList_PrefersToolsJsonWrittenByEditor()
        {
            File.WriteAllText(Path.Combine(_home, "tools.json"), "[{\"name\":\"from_editor\"}]");
            var b = StartBridge();
            var list = await b.Rpc("tools/list", new JObject());
            Assert.AreEqual("from_editor", list["result"]!["tools"]![0]!["name"]!.ToString());
        }

        [TestMethod]
        public async Task NoWindows_ExplainsAndDoesNotCrash()
        {
            var b = StartBridge();
            var r = await b.Rpc("tools/call", Start(@"C:\anything"));
            Assert.IsTrue(IsError(r));
            StringAssert.Contains(Text(r), "not running in any editor window");
            Assert.IsNotNull((await b.Rpc("ping", new JObject()))["result"], "still alive");
        }

        [TestMethod]
        public async Task Routing_DeepestFolderWins_DeadAndUnknownAreErrors()
        {
            string projA = Path.Combine(_home, "projA");
            string sub = Path.Combine(projA, "sub");
            Window("a", new[] { projA }, 1, (a, c) => Answer("A"));
            Window("b", new[] { sub }, 2, (a, c) => Answer("B"));
            Register("dead", 999999, 1, "x", new[] { Path.Combine(_home, "dead") }, 3);
            File.WriteAllText(Path.Combine(_home, "windows", "half.json"), "{\"port\": 12"); // being written
            var b = StartBridge();

            Assert.AreEqual("A", Text(await b.Rpc("tools/call", Start(Path.Combine(projA, "src")))));
            Assert.AreEqual("B", Text(await b.Rpc("tools/call", Start(Path.Combine(sub, "x")))));
            // Windows paths: case and slash direction don't matter, nor a trailing separator.
            Assert.AreEqual("B", Text(await b.Rpc("tools/call", Start(sub.ToUpperInvariant().Replace('\\', '/') + "/"))));
            // project_root above the open folders still finds one; as in bridge.js the deepest folder wins here too.
            Assert.AreEqual("B", Text(await b.Rpc("tools/call", Start(_home))));

            var dead = await b.Rpc("tools/call", Start(Path.Combine(_home, "dead")));
            Assert.IsTrue(IsError(dead));
            StringAssert.Contains(Text(dead), "No editor window with Ghost Coder has");

            var several = await b.Rpc("tools/call", Start(null));
            Assert.IsTrue(IsError(several));
            StringAssert.Contains(Text(several), "set \"project_root\"");
            Assert.IsFalse(Text(several).Contains("dead"), "dead windows are not listed");
        }

        [TestMethod]
        public async Task SingleWindow_NoProjectRootNeeded()
        {
            Window("only", new string[0], 1, (a, c) => Answer("only"));
            var b = StartBridge();
            Assert.AreEqual("only", Text(await b.Rpc("tools/call", Start(null))));
        }

        [TestMethod]
        public async Task Status_PrefersWindowWithSessionInProgress()
        {
            Window("idle", new[] { Path.Combine(_home, "p1") }, 5, (a, c) => Answer("-"));
            Window("busy", new[] { Path.Combine(_home, "p2") }, 1, (a, c) => Answer("-"),
                (a, c) => Answer("{\n  \"state\": \"in_progress\"\n}"));
            var b = StartBridge();

            var r = await b.Rpc("tools/call", new JObject { ["name"] = "ghost_coder_status", ["arguments"] = new JObject() });
            StringAssert.Contains(Text(r), "in_progress");

            // With project_root only that window is asked.
            r = await b.Rpc("tools/call", new JObject { ["name"] = "ghost_coder_status", ["arguments"] = new JObject { ["project_root"] = Path.Combine(_home, "p1") } });
            StringAssert.Contains(Text(r), "idle");
        }

        [TestMethod]
        public async Task UnreachableWindow_ClearError()
        {
            var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            int closedPort = ((IPEndPoint)probe.LocalEndpoint).Port;
            probe.Stop();
            Register("gone", Environment.ProcessId, closedPort, "t", new[] { Path.Combine(_home, "p") }, 1);
            var b = StartBridge();

            var r = await b.Rpc("tools/call", Start(Path.Combine(_home, "p")));
            Assert.IsTrue(IsError(r));
            StringAssert.Contains(Text(r), "Could not reach the Ghost Coder window");
        }

        [TestMethod]
        public async Task ForwardsArgumentsAsUtf8_AndTheAgentName()
        {
            JObject? seenArgs = null;
            string? seenClient = "unset";
            Window("w", new[] { Path.Combine(_home, "p") }, 1, (a, c) =>
            {
                seenArgs = a;
                seenClient = c.Client;
                return Answer("çalıştı ✓");
            });

            // Agent that does not name itself: no client.
            var anonymous = StartBridge();
            await anonymous.Rpc("tools/call", Start(Path.Combine(_home, "p")));
            Assert.IsNull(seenClient);

            var b = StartBridge();
            await b.Rpc("initialize", new JObject { ["clientInfo"] = new JObject { ["name"] = "Claude Code\n çğü" } });
            var r = await b.Rpc("tools/call", Start(Path.Combine(_home, "p"), "Türkçe: ığüşöç İ"));
            Assert.AreEqual("çalıştı ✓", Text(r));
            Assert.AreEqual("Türkçe: ığüşöç İ", seenArgs!["summary"]!.ToString());
            Assert.AreEqual("Claude Code çğü", seenClient, "control characters dropped, non-ASCII kept");

            // The display title wins over the id (Claude Code sends both).
            var titled = StartBridge();
            await titled.Rpc("initialize", new JObject { ["clientInfo"] = new JObject { ["name"] = "claude-code", ["title"] = "Claude Code" } });
            await titled.Rpc("tools/call", Start(Path.Combine(_home, "p")));
            Assert.AreEqual("Claude Code", seenClient);
            var untitled = StartBridge();
            await untitled.Rpc("initialize", new JObject { ["clientInfo"] = new JObject { ["name"] = "codex-mcp-client", ["title"] = " " } });
            await untitled.Rpc("tools/call", Start(Path.Combine(_home, "p")));
            Assert.AreEqual("codex-mcp-client", seenClient, "blank title: the name");
        }

        [TestMethod]
        public void ClientFromHeader_IsDecodedAndSanitized()
        {
            Assert.IsNull(McpServer.ClientFromHeader(null));
            Assert.IsNull(McpServer.ClientFromHeader("  "));
            Assert.IsNull(McpServer.ClientFromHeader("%0A%09"));
            Assert.AreEqual("claude-code", McpServer.ClientFromHeader("claude-code"));
            Assert.AreEqual("Gemini CLI", McpServer.ClientFromHeader("Gemini%20CLI"));
            Assert.AreEqual("ab", McpServer.ClientFromHeader("a%00%1Bb"));
            Assert.AreEqual("100%", McpServer.ClientFromHeader("100%"), "not percent-encoding: kept as is (as in mcp.js)");
            Assert.AreEqual(64, McpServer.ClientFromHeader(new string('x', 500))!.Length);
        }

        /// <summary>The bridge as a child process; answers are matched to requests by id.</summary>
        private sealed class BridgeProcess : IDisposable
        {
            private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(20);
            private readonly Process _process;
            private readonly ConcurrentDictionary<string, TaskCompletionSource<JObject>> _waiting = new ConcurrentDictionary<string, TaskCompletionSource<JObject>>();
            private readonly BlockingCollection<JObject> _unmatched = new BlockingCollection<JObject>();
            private int _nextId;

            public BridgeProcess(string exe, string home)
            {
                var psi = new ProcessStartInfo(exe)
                {
                    UseShellExecute = false,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    StandardInputEncoding = new UTF8Encoding(false),
                    StandardOutputEncoding = new UTF8Encoding(false),
                    CreateNoWindow = true,
                };
                psi.Environment["GHOST_CODER_HOME"] = home;
                _process = Process.Start(psi)!;
                _process.StandardInput.AutoFlush = true;
                _ = Task.Run(ReadLoop);
            }

            private async Task ReadLoop()
            {
                string? line;
                while ((line = await _process.StandardOutput.ReadLineAsync()) != null)
                {
                    var token = JToken.Parse(line);
                    if (token is JArray arr)
                    {
                        _unmatched.Add(new JObject { ["batch"] = arr });
                        continue;
                    }
                    var msg = (JObject)token;
                    string id = msg["id"]?.ToString() ?? string.Empty;
                    if (id.Length > 0 && _waiting.TryRemove(id, out var tcs)) tcs.SetResult(msg);
                    else _unmatched.Add(msg);
                }
            }

            public void Send(JObject msg) => SendRaw(msg.ToString(Newtonsoft.Json.Formatting.None));

            public void SendRaw(string line) => _process.StandardInput.Write(line + "\n");

            public async Task<JObject> Rpc(string method, JObject @params)
            {
                string id = "r" + Interlocked.Increment(ref _nextId);
                var tcs = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
                _waiting[id] = tcs;
                Send(new JObject { ["jsonrpc"] = "2.0", ["id"] = id, ["method"] = method, ["params"] = @params });
                return await tcs.Task.WaitAsync(Timeout);
            }

            public Task<JObject> NextUnmatched() => Task.Run(() =>
                _unmatched.TryTake(out var msg, Timeout) ? msg : throw new TimeoutException("no answer from the bridge"));

            public void Dispose()
            {
                try
                {
                    if (!_process.HasExited) _process.Kill();
                }
                catch (InvalidOperationException) { }
                _process.Dispose();
            }
        }
    }
}
