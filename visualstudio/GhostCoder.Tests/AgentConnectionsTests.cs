using System.IO;
using GhostCoder.Core.Agents;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    [TestClass]
    public class AgentConnectionsTests
    {
        private string _home = string.Empty;
        private string _exe = string.Empty;
        private FakeCli _cli = new FakeCli(string.Empty);

        [TestInitialize]
        public void Setup()
        {
            _home = Path.Combine(Path.GetTempPath(), "gc-agents-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_home);
            _exe = Path.Combine(_home, ".ghost-coder", "bridge", "GhostCoder.Bridge.exe");
            Directory.CreateDirectory(Path.GetDirectoryName(_exe)!);
            File.WriteAllText(_exe, "exe");
            _cli = new FakeCli(_home);
        }

        [TestCleanup]
        public void Cleanup()
        {
            try { Directory.Delete(_home, true); } catch (IOException) { }
        }

        private AgentConnections Agents() => new AgentConnections(_home, _exe, _cli);
        private string P(params string[] parts) => Path.Combine(new[] { _home }.Concat(parts).ToArray());
        private AgentState State(string id) => Agents().Status(id).State;

        [TestMethod]
        public void List_NothingInstalled_AllMissing()
        {
            var list = Agents().List();
            CollectionAssert.AreEqual(new[] { "claude", "codex", "gemini", "antigravity", "agy" }, list.Select(a => a.Id).ToArray());
            Assert.IsTrue(list.All(a => a.State == AgentState.Missing));
            Assert.ThrowsExactly<AgentConfigException>(() => Agents().Connect("codex"), "not installed: nothing written");
            Assert.IsFalse(Directory.Exists(P(".codex")));
            Assert.ThrowsExactly<AgentConfigException>(() => Agents().Connect("nope"));
        }

        [TestMethod]
        public void Json_ConnectKeepsEverythingElse_DisconnectRemovesOnlyOurs()
        {
            Directory.CreateDirectory(P(".gemini"));
            string original = "{\r\n  \"security\": { \"auth\": \"oauth\" },\r\n  \"mcpServers\": { \"other\": { \"command\": \"x\" } }\r\n}";
            File.WriteAllText(P(".gemini", "settings.json"), original);
            Assert.AreEqual(AgentState.Off, State("gemini"));

            Assert.AreEqual(AgentState.Connected, Agents().Connect("gemini").State);
            var j = JObject.Parse(File.ReadAllText(P(".gemini", "settings.json")));
            Assert.AreEqual("oauth", j["security"]!["auth"]!.ToString());
            Assert.AreEqual("x", j["mcpServers"]!["other"]!["command"]!.ToString());
            Assert.AreEqual(_exe, j["mcpServers"]!["ghost-coder"]!["command"]!.ToString());
            Assert.AreEqual(original, File.ReadAllText(P(".gemini", "settings.json.ghost-coder.bak")), "backup of the original");
            StringAssert.Contains(File.ReadAllText(P(".gemini", "settings.json")), "\r\n", "the file's own line endings");

            Assert.AreEqual(AgentState.Off, Agents().Disconnect("gemini").State);
            j = JObject.Parse(File.ReadAllText(P(".gemini", "settings.json")));
            Assert.IsNull(j["mcpServers"]!["ghost-coder"]);
            Assert.IsNotNull(j["mcpServers"]!["other"]);
            Assert.AreEqual(0, Directory.GetFiles(P(".gemini"), "*.tmp").Length);
        }

        [TestMethod]
        public void Json_EmptyOrMissingFile_IsCreated()
        {
            Directory.CreateDirectory(P(".gemini", "antigravity"));
            File.WriteAllText(P(".gemini", "antigravity", "mcp_config.json"), ""); // Antigravity leaves it empty
            Assert.AreEqual(AgentState.Connected, Agents().Connect("antigravity").State);
            Assert.AreEqual(_exe, JObject.Parse(File.ReadAllText(P(".gemini", "antigravity", "mcp_config.json")))["mcpServers"]!["ghost-coder"]!["command"]!.ToString());

            _cli.Installed.Add("gemini"); // CLI installed, no settings.json yet
            Assert.AreEqual(AgentState.Connected, Agents().Connect("gemini").State);

            // The Antigravity CLI: its own list in ~/.gemini/config (made when missing); the IDE's stays as it is.
            string ide = File.ReadAllText(P(".gemini", "antigravity", "mcp_config.json"));
            _cli.Installed.Add("agy");
            Assert.AreEqual(AgentState.Off, State("agy"));
            Assert.AreEqual(AgentState.Connected, Agents().Connect("agy").State);
            Assert.AreEqual(_exe, JObject.Parse(File.ReadAllText(P(".gemini", "config", "mcp_config.json")))["mcpServers"]!["ghost-coder"]!["command"]!.ToString());
            Assert.AreEqual(ide, File.ReadAllText(P(".gemini", "antigravity", "mcp_config.json")));
            Assert.AreEqual(AgentState.Off, Agents().Disconnect("agy").State);
        }

        [TestMethod]
        public void Json_RefusesWhatItCannotWriteBack()
        {
            Directory.CreateDirectory(P(".gemini"));
            string file = P(".gemini", "settings.json");
            foreach (string bad in new[]
            {
                "{ \"a\": 1, // my note\n }",
                "{ not json",
                "[1, 2]",
                "{ \"mcpServers\": [] }",
                "{ \"a\": 1, \"a\": 2 }",
            })
            {
                File.WriteAllText(file, bad);
                Assert.ThrowsExactly<AgentConfigException>(() => Agents().Connect("gemini"), bad);
                Assert.AreEqual(bad, File.ReadAllText(file), "left untouched: " + bad);
                Assert.IsNotNull(Agents().Status("gemini").Error, "status shows the problem: " + bad);
            }
        }

        [TestMethod]
        public void DifferentEntry_IsReportedAndReplacedOnConnect()
        {
            Directory.CreateDirectory(P(".gemini", "antigravity"));
            string file = P(".gemini", "antigravity", "mcp_config.json");
            File.WriteAllText(file, "{\"mcpServers\":{\"ghost-coder\":{\"command\":\"node\",\"args\":[\"bridge.js\"]}}}");
            Assert.AreEqual(AgentState.Different, State("antigravity"));
            Agents().Connect("antigravity");
            Assert.AreEqual(AgentState.Connected, State("antigravity"));
            Assert.AreEqual(0, ((JArray)JObject.Parse(File.ReadAllText(file))["mcpServers"]!["ghost-coder"]!["args"]!).Count);
        }

        [TestMethod]
        public void Codex_Toml_ConnectAndDisconnect()
        {
            Directory.CreateDirectory(P(".codex"));
            string file = P(".codex", "config.toml");
            string original = "model = \"gpt\"\n\n[mcp_servers.openaiDeveloperDocs]\nurl = \"https://developers.openai.com/mcp\"\n\n[features]\nmemories = true\n";
            File.WriteAllText(file, original);
            Assert.AreEqual(AgentState.Off, State("codex"));

            Agents().Connect("codex");
            Assert.AreEqual(AgentState.Connected, State("codex"));
            Assert.AreEqual(original + "\n[mcp_servers.ghost-coder]\ncommand = " + CodexToml.Quote(_exe) + "\n", File.ReadAllText(file));

            Agents().Connect("codex"); // already connected: unchanged
            Agents().Disconnect("codex");
            Assert.AreEqual(original, File.ReadAllText(file), "back to the user's file, byte for byte");
            Assert.AreEqual(AgentState.Off, State("codex"));
        }

        [TestMethod]
        public void CodexToml_ReplacesInPlace_KeepsNeighbors()
        {
            string text = "# top\r\n[mcp_servers.\"ghost-coder\"] # old\r\ncommand = 'C:\\old\\bridge.exe'\r\nargs = [\"a\"]\r\n\r\n[mcp_servers.ghost-coder.env]\r\nX = \"1\"\r\n\r\n[other]\r\nk = 1\r\n";
            Assert.AreEqual(@"C:\old\bridge.exe", CodexToml.ReadCommand(text, out bool present));
            Assert.IsTrue(present);

            string set = CodexToml.SetServer(text, @"C:\new ""q""\b.exe");
            Assert.AreEqual("# top\r\n[mcp_servers.ghost-coder]\r\ncommand = \"C:\\\\new \\\"q\\\"\\\\b.exe\"\r\n\r\n[other]\r\nk = 1\r\n", set);
            Assert.AreEqual(@"C:\new ""q""\b.exe", CodexToml.ReadCommand(set, out _), "round trip through TOML escaping");

            Assert.AreEqual("# top\r\n[other]\r\nk = 1\r\n", CodexToml.RemoveServer(set));
            Assert.AreEqual("[other]\nk = 1\n", CodexToml.RemoveServer("[mcp_servers.ghost-coder]\ncommand = \"x\"\n\n[other]\nk = 1\n"));
            Assert.AreEqual("", CodexToml.RemoveServer("[mcp_servers.ghost-coder]\ncommand = \"x\"\n"));
            Assert.AreEqual("a = 1\n", CodexToml.RemoveServer("a = 1\n"), "nothing of ours: unchanged");
            Assert.IsNull(CodexToml.ReadCommand("[mcp_servers.ghost-coder-old]\ncommand = \"x\"\n", out present));
            Assert.IsFalse(present, "a similar name is not ours");
        }

        [TestMethod]
        public void CodexToml_RefusesFormsItCannotEdit()
        {
            foreach (string text in new[]
            {
                "mcp_servers = { other = { command = \"x\" } }\n",
                "mcp_servers.ghost-coder.command = \"x\"\n",
                "[mcp_servers]\nghost-coder = { command = \"x\" }\n",
            })
            {
                Assert.ThrowsExactly<AgentConfigException>(() => CodexToml.SetServer(text, "y"), text);
            }
        }

        [TestMethod]
        public void Claude_UsesItsOwnCommand()
        {
            _cli.Installed.Add("claude");
            Assert.AreEqual(AgentState.Off, State("claude"));

            Assert.AreEqual(AgentState.Connected, Agents().Connect("claude").State);
            CollectionAssert.AreEqual(new[] { "mcp", "add", "--scope", "user", "ghost-coder", "--", _exe }, _cli.Calls.Last());
            Assert.AreEqual(1, _cli.Calls.Count, "nothing to remove first");

            Agents().Connect("claude"); // reconnect: remove, then add
            CollectionAssert.AreEqual(new[] { "remove", "add" }, _cli.Calls.Skip(1).Select(c => c[1]).ToArray());

            Assert.AreEqual(AgentState.Off, Agents().Disconnect("claude").State);

            _cli.FailWith = "MCP server ghost-coder already exists";
            var ex = Assert.ThrowsExactly<AgentConfigException>(() => Agents().Connect("claude"));
            StringAssert.Contains(ex.Message, "already exists", "the tool's own message is shown");
        }

        [TestMethod]
        public void QuoteArg_RoundTripsWindowsRules()
        {
            Assert.AreEqual("plain", ProcessAgentCli.QuoteArg("plain"));
            Assert.AreEqual("\"\"", ProcessAgentCli.QuoteArg(""));
            Assert.AreEqual("\"C:\\Program Files\\x.exe\"", ProcessAgentCli.QuoteArg(@"C:\Program Files\x.exe"));
            Assert.AreEqual("\"a\\\\ b\\\\\\\\\"", ProcessAgentCli.QuoteArg(@"a\\ b\\"), "trailing backslashes doubled before the quote");
            Assert.AreEqual("\"say \\\"hi\\\"\"", ProcessAgentCli.QuoteArg("say \"hi\""));
            Assert.AreEqual("C:\\dir\\", ProcessAgentCli.QuoteArg(@"C:\dir\"), "no quotes needed: backslashes stay literal");
        }

        /// <summary>Plays `claude mcp add/remove` by editing a fake ~/.claude.json the way Claude Code does.</summary>
        private sealed class FakeCli : IAgentCli
        {
            private readonly string _home;
            public readonly HashSet<string> Installed = new HashSet<string>();
            public readonly List<string[]> Calls = new List<string[]>();
            public string? FailWith;

            public FakeCli(string home) { _home = home; }

            public string? Find(string name) => Installed.Contains(name) ? Path.Combine(_home, "bin", name + ".exe") : null;

            public CliResult Run(string path, IReadOnlyList<string> args, CliOptions? options = null)
            {
                Calls.Add(args.ToArray());
                if (FailWith != null) return new CliResult(1, FailWith);
                string file = Path.Combine(_home, ".claude.json");
                var j = File.Exists(file) ? JObject.Parse(File.ReadAllText(file)) : new JObject { ["numStartups"] = 3 };
                if (j["mcpServers"] == null) j["mcpServers"] = new JObject();
                var servers = (JObject)j["mcpServers"]!;
                if (args[1] == "add")
                {
                    if (servers[args[4]] != null) return new CliResult(1, "already exists");
                    servers[args[4]] = new JObject { ["type"] = "stdio", ["command"] = args[6], ["args"] = new JArray(), ["env"] = new JObject() };
                }
                else if (servers.Remove(args[4]) == false)
                {
                    return new CliResult(1, "No MCP server found");
                }
                File.WriteAllText(file, j.ToString());
                return new CliResult(0, "ok");
            }
        }
    }
}
