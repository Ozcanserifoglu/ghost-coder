using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using GhostCoder.Core.Agents;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Mcp;
using GhostCoder.Core.Models;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Stats;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    /// <summary>
    /// Runs shared/testcases/*.json, the same cases the VS Code extension runs (test/shared.test.js),
    /// so any behavior difference between the two editors breaks a test. Each case is its own test row.
    /// </summary>
    [TestClass]
    public class SharedCaseTests
    {
        private static string SharedPath(params string[] parts) =>
            Path.Combine(new[] { AppContext.BaseDirectory, "shared" }.Concat(parts).ToArray());

        private static Dictionary<string, JObject> LoadCases(string file, string section)
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", file + ".json")));
            var cases = new Dictionary<string, JObject>();
            foreach (JObject c in (JArray)root[section]!)
            {
                string name = (string)c["name"]!;
                if (cases.ContainsKey(name)) throw new InvalidOperationException($"Duplicate case name in {file}.json: {name}");
                cases[name] = c;
            }
            return cases;
        }

        private static readonly Lazy<Dictionary<string, JObject>> MatchData = new(() => LoadCases("matcher", "match"));
        private static readonly Lazy<Dictionary<string, JObject>> NormalizeData = new(() => LoadCases("normalize", "normalize"));
        private static readonly Lazy<Dictionary<string, JObject>> ValidateData = new(() => LoadCases("validate", "validate"));

        public static IEnumerable<object[]> MatchCases => MatchData.Value.Keys.Select(k => new object[] { k });
        public static IEnumerable<object[]> NormalizeCases => NormalizeData.Value.Keys.Select(k => new object[] { k });
        public static IEnumerable<object[]> ValidateCases => ValidateData.Value.Keys.Select(k => new object[] { k });

        private static string Json(JToken? t) => t == null ? "null" : t.ToString(Formatting.None);

        [TestMethod]
        [DynamicData(nameof(MatchCases))]
        public void Match(string name)
        {
            var c = MatchData.Value[name];
            string target = (string)c["target"]!;
            string typed = (string)c["typed"]!;
            bool nested = (bool?)c["nested"] ?? false;
            bool indentSensitive = (bool?)c["indentSensitive"] ?? false;
            var pairs = nested ? CodeMatcher.BracketPairs(target) : null;

            var r = CodeMatcher.Match(typed, target, pairs, indentSensitive);
            var actual = new JObject
            {
                ["error"] = r.Error,
                ["done"] = r.Done,
                ["targetIndex"] = r.TargetIndex,
                ["errorAt"] = r.ErrorAt,
                ["holeAt"] = r.HoleAt,
                ["holes"] = r.Holes.Count,
                ["reason"] = r.Reason == null ? JValue.CreateNull() : r.Reason
            };
            foreach (var p in (JObject?)c["expect"] ?? new JObject())
            {
                Assert.IsTrue(actual.ContainsKey(p.Key), $"{name}: unknown expect key {p.Key}");
                Assert.AreEqual(Json(p.Value), Json(actual[p.Key]), $"{name}: {p.Key}");
            }

            // The ghost goes where the next typing happens; a hint starts fresh after whitespace (as in the editor).
            string before = typed.Substring(0, r.HoleAt);
            bool endsWithWs = before.Length == 0 || char.IsWhiteSpace(before[before.Length - 1]);
            foreach (var p in (JObject?)c["ghost"] ?? new JObject())
            {
                var mode = p.Key == "word" ? GhostMode.Word : GhostMode.Line;
                string ghost = CodeMatcher.GhostPreview(target, r.TargetIndex, endsWithWs, mode, 120, indentSensitive, nested, pairs, r.HoleClose);
                Assert.AreEqual((string)p.Value!, ghost, $"{name}: ghost ({p.Key})");
            }
        }

        [TestMethod]
        public void MatcherHelpers()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "matcher.json")));

            foreach (var c in root["bracketPairs"]!)
            {
                Assert.AreEqual((int)c["count"]!, CodeMatcher.BracketPairs((string)c["code"]!).Count, (string?)c["name"]);
            }

            foreach (var c in root["findLoose"]!)
            {
                var f = CodeMatcher.FindLoose((string)c["hay"]!, (string)c["needle"]!, (int)c["near"]!);
                JToken actual = f == null ? JValue.CreateNull() : new JObject { ["start"] = f.Start, ["end"] = f.End };
                Assert.AreEqual(Json(c["expect"]), Json(actual), (string?)c["name"]);
            }

            foreach (var c in root["adjustRegion"]!)
            {
                var region = new TextRegion((int)c["region"]!["start"]!, (int)c["region"]!["end"]!);
                var r = CodeMatcher.AdjustRegion(region, (int)c["a"]!, (int)c["b"]!, (int)c["len"]!);
                Assert.AreEqual(Json(c["expect"]), Json(new JObject { ["start"] = r.Start, ["end"] = r.End }), (string?)c["name"]);
            }

            foreach (var c in root["shiftOffset"]!)
            {
                Assert.AreEqual((int)c["expect"]!, CodeMatcher.ShiftOffset((int)c["offset"]!, (int)c["a"]!, (int)c["b"]!, (int)c["len"]!), (string?)c["name"]);
            }
        }

        [TestMethod]
        [DynamicData(nameof(NormalizeCases))]
        public void Normalize(string name)
        {
            var c = NormalizeData.Value[name];
            var input = (JObject)c["input"]!;
            string? error = (string?)c["error"];

            if (error != null)
            {
                var ex = Assert.ThrowsExactly<InvalidOperationException>(() => PlanNormalizer.Normalize(input), name);
                Assert.AreEqual(error, ex.Message, name);
                return;
            }

            var plan = PlanNormalizer.Normalize(input);
            var actual = new JObject
            {
                ["summary"] = plan.Summary,
                ["steps"] = new JArray(plan.Steps.Select(s => new JObject
                {
                    ["kind"] = s.Kind.ToWire(),
                    ["file"] = s.File,
                    ["title"] = s.Title,
                    ["explanation"] = s.Explanation,
                    ["anchor"] = s.Anchor,
                    ["code"] = s.Code
                }))
            };
            Assert.AreEqual(Json(c["expect"]), Json(actual), name);
        }

        [TestMethod]
        [DynamicData(nameof(ValidateCases))]
        public async Task Validate(string name)
        {
            var c = ValidateData.Value[name];
            // In-memory project; only the root path is real-looking, nothing touches the disk.
            string root = Path.Combine(Path.GetTempPath(), "ghost-coder-shared-proj");
            var files = new MemoryFileProvider();
            foreach (var f in (JObject)c["files"]!)
            {
                files.SetFile(Path.Combine(root, f.Key.Replace('/', Path.DirectorySeparatorChar)), (string?)f.Value);
            }

            var plan = PlanNormalizer.Normalize((JObject)c["plan"]!);
            var errors = await PlanValidator.ValidatePlanAsync(plan, root, null, files);
            Assert.AreEqual(Json(c["errors"]), Json(new JArray(errors)), name);
        }

        [TestMethod]
        public void Prompts()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "prompts.json")));

            foreach (var c in root["render"]!)
            {
                string name = (string)c["name"]!;
                var vars = ((JObject)c["vars"]!).Properties().ToDictionary(p => p.Name, p => (string)p.Value!);
                string? error = (string?)c["error"];
                if (error != null)
                {
                    var ex = Assert.ThrowsExactly<InvalidOperationException>(() => PromptTemplates.Render((string)c["template"]!, vars), name);
                    Assert.AreEqual(error, ex.Message, name);
                }
                else
                {
                    Assert.AreEqual((string)c["expect"]!, PromptTemplates.Render((string)c["template"]!, vars), name);
                }
            }

            foreach (var c in root["prompts"]!)
            {
                string name = (string)c["name"]!;
                string language = (string)c["language"]!;
                string text = (string)c["prompt"]! == "system" ? PromptTemplates.SystemPrompt(language) : PromptTemplates.PlanRules(language, true);
                foreach (string s in c["contains"]!.Values<string>().OfType<string>()) StringAssert.Contains(text, s, $"{name}: should contain {s}");
                foreach (string s in c["notContains"]!.Values<string>().OfType<string>()) Assert.IsFalse(text.Contains(s), $"{name}: should not contain {s}");
            }
        }

        private static JObject SummaryJson(SessionSummary s) => new JObject
        {
            ["agent"] = s.Agent, ["outcome"] = s.Outcome, ["steps"] = s.Steps, ["skippedSteps"] = s.SkippedSteps,
            ["chars"] = s.Chars, ["lines"] = s.Lines, ["mistakes"] = s.Mistakes, ["activeSeconds"] = s.ActiveSeconds, ["seconds"] = s.Seconds
        };

        private static StatsData DataFrom(JToken? days) =>
            StatsStore.Parse(new JObject { ["version"] = 1, ["days"] = days ?? new JObject() }.ToString());

        private static void AssertJson(JToken expected, JToken actual, string name) =>
            Assert.IsTrue(JToken.DeepEquals(expected, actual), $"{name}\nexpected: {Json(expected)}\nactual:   {Json(actual)}");

        [TestMethod]
        public void Stats()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "stats.json")));

            foreach (var c in root["session"]!)
            {
                StatsTracker? t = null;
                SessionSummary? summary = null;
                foreach (var e in c["events"]!)
                {
                    switch ((string)e["type"]!)
                    {
                        case "start": t = new StatsTracker((string)e["agent"]!, (long)e["at"]!); break;
                        case "input": t!.Input((long)e["at"]!); break;
                        case "mistake": t!.Mistake(); break;
                        case "step": t!.Step((bool)e["skipped"]!, new StepCredit((long)e["chars"]!, (long)e["lines"]!)); break;
                        case "end": summary = t!.End((string)e["outcome"]!, (long)e["at"]!); break;
                    }
                }
                AssertJson(c["expect"]!, SummaryJson(summary!), (string)c["name"]!);
            }

            foreach (var c in root["stepCredit"]!)
            {
                var credit = StatsTracker.Credit(WireNames.ParseStepKind((string)c["kind"]!), (string)c["code"]!, (string?)c["typed"], (int?)c["errorAt"], (bool)c["skipped"]!, (long?)c["accepted"] ?? 0);
                AssertJson(c["expect"]!, new JObject { ["chars"] = credit.Chars, ["lines"] = credit.Lines }, (string)c["name"]!);
            }

            foreach (var c in root["addSession"]!)
            {
                var s = c["summary"]!;
                var summary = new SessionSummary
                {
                    Agent = (string)s["agent"]!, Outcome = (string)s["outcome"]!, Steps = (long)s["steps"]!, SkippedSteps = (long)s["skippedSteps"]!,
                    Chars = (long)s["chars"]!, Lines = (long)s["lines"]!, Mistakes = (long)s["mistakes"]!, ActiveSeconds = (long)s["activeSeconds"]!, Seconds = (long)s["seconds"]!
                };
                var data = StatsStore.AddSession(DataFrom(c["days"]), (string)c["day"]!, summary);
                AssertJson(c["expect"]!, StatsStore.ToJson(data)["days"]!, (string)c["name"]!);
            }

            foreach (var c in root["prune"]!)
            {
                var days = new JObject();
                foreach (string d in c["days"]!.Values<string>().OfType<string>()) days[d] = new JObject { ["chars"] = 1 };
                var data = StatsStore.Prune(DataFrom(days), (string)c["today"]!, (int)c["keepDays"]!);
                AssertJson(c["expect"]!, new JArray(data.Days.Keys), (string)c["name"]!);
            }

            foreach (var c in root["streak"]!)
            {
                var days = new JObject();
                foreach (string d in c["activeDays"]!.Values<string>().OfType<string>()) days[d] = new JObject { ["sessions"] = 1, ["chars"] = 10 };
                foreach (string d in (c["idleDays"] ?? new JArray()).Values<string>().OfType<string>()) days[d] = new JObject { ["sessions"] = 1, ["chars"] = 0 };
                Assert.AreEqual((int)c["expect"]!, StatsStore.Streak(DataFrom(days), (string)c["today"]!), (string)c["name"]!);
            }

            foreach (var c in root["totals"]!)
            {
                var t = StatsStore.Totals(DataFrom(c["days"]), (string)c["today"]!, (int)c["span"]!);
                var actual = t.Sum.ToJson();
                actual["accuracy"] = t.Accuracy.HasValue ? t.Accuracy.Value : JValue.CreateNull();
                AssertJson(c["expect"]!, actual, (string)c["name"]!);
            }

            foreach (var c in root["message"]!)
            {
                AssertJson(c["expect"]!, StatsStore.PanelMessage(DataFrom(c["days"]), (string)c["today"]!), (string)c["name"]!);
            }

            foreach (var c in root["parse"]!)
            {
                string name = (string)c["name"]!;
                string? error = (string?)c["error"];
                if (error != null)
                {
                    var ex = Assert.ThrowsExactly<StatsFileException>(() => StatsStore.Parse((string)c["text"]!), name);
                    Assert.AreEqual(error, ex.Message, name);
                }
                else
                {
                    AssertJson(c["expect"]!, StatsStore.ToJson(StatsStore.Parse((string)c["text"]!)), name);
                }
            }
        }

        [TestMethod]
        public void ToolDefinitionsComeFromSharedFile()
        {
            var shared = JArray.Parse(File.ReadAllText(SharedPath("tools.json")));
            Assert.IsTrue(JToken.DeepEquals(shared, McpServer.GetToolDefinitions()), "McpServer must serve shared/tools.json unchanged");
        }

        [TestMethod]
        public void Usage()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "usage.json")));
            foreach (var c in root["claude"]!)
            {
                AssertJson(c["expect"]!, (JToken?)AgentUsage.ParseClaude((string)c["text"]!) ?? JValue.CreateNull(), (string)c["name"]!);
            }
            foreach (var c in root["codex"]!)
            {
                var lines = c["lines"]!.Select(l => (string)l!);
                AssertJson(c["expect"]!, (JToken?)AgentUsage.ParseCodex(lines, (double)c["now"]!) ?? JValue.CreateNull(), (string)c["name"]!);
            }
            foreach (var c in root["agy"]!)
            {
                AssertJson(c["expect"]!, (JToken?)AgentUsage.ParseAgy((string)c["text"]!, (double)c["nowMs"]!) ?? JValue.CreateNull(), (string)c["name"]!);
            }
        }

        [TestMethod]
        public void UserMessage()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "user-message.json")));
            foreach (var c in root["cases"]!)
            {
                var input = c["input"]!;
                string name = (string)c["name"]!;
                string text = input["textLines"] is JObject tl
                    ? string.Join("\n", Enumerable.Repeat((string)tl["line"]!, (int)tl["count"]!))
                    : (string)input["text"]!;
                string output = LlmClient.BuildUserMessage(
                    (string)input["fileName"]!, (string)input["languageId"]!, text, (int)input["cursorLine"]!,
                    (string)input["selection"]!, (string)input["prompt"]!,
                    input["projectFiles"]!.Values<string>().OfType<string>(),
                    input["otherFiles"]!.Select(f => ((string)f["path"]!, (string)f["text"]!)));
                if (c["expect"] != null) Assert.AreEqual((string)c["expect"]!, output, name);
                foreach (string s in (c["expectContains"] ?? new JArray()).Values<string>().OfType<string>()) StringAssert.Contains(output, s, name);
                if (c["expectFileLines"] != null)
                {
                    int start = output.IndexOf("<file>\n", StringComparison.Ordinal) + 7;
                    string file = output.Substring(start, output.IndexOf("\n</file>", StringComparison.Ordinal) - start);
                    Assert.AreEqual((int)c["expectFileLines"]!, file.Split('\n').Length, name);
                }
            }
        }

        [TestMethod]
        public void UserMessage_Retry()
        {
            foreach (var c in JObject.Parse(File.ReadAllText(SharedPath("testcases", "user-message.json")))["retry"]!)
            {
                Assert.AreEqual((string)c["expect"]!, LlmClient.BuildRetryMessage((string)c["message"]!, c["errors"]!.Values<string>().OfType<string>()), (string)c["name"]!);
            }
        }

        [TestMethod]
        public void SecretFileNames()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "secret-files.json")));
            foreach (string f in root["secret"]!.Values<string>().OfType<string>()) Assert.IsTrue(GhostCoder.Core.Security.SecretFiles.IsSecret(f), "secret: " + f);
            foreach (string f in root["normal"]!.Values<string>().OfType<string>()) Assert.IsFalse(GhostCoder.Core.Security.SecretFiles.IsSecret(f), "not secret: " + f);
            var picked = LlmClient.PickOtherFiles(new[] { ("src/a.js", "a"), (".env", "TOKEN=x") });
            CollectionAssert.AreEqual(new[] { "src/a.js" }, picked.Select(f => f.Path).ToArray());
        }

        [TestMethod]
        public void ExplainLine()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "explain.json")));
            foreach (var c in root["currentLine"]!)
            {
                var line = LineExplainer.CurrentLine((string)c["code"]!, (int)c["index"]!);
                Assert.AreEqual((int)c["expect"]!["number"]!, line.Number, (string)c["name"]!);
                Assert.AreEqual((string)c["expect"]!["text"]!, line.Text, (string)c["name"]!);
            }
            foreach (var c in root["message"]!)
            {
                var i = c["input"]!;
                string actual = LineExplainer.BuildMessage((string?)i["file"], (string)i["title"]!, (string?)i["explanation"], (string)i["code"]!,
                    new CodeLine((int)i["line"]!["number"]!, (string)i["line"]!["text"]!), (string)i["typed"]!);
                Assert.AreEqual((string)c["expect"]!, actual, (string)c["name"]!);
            }
            StringAssert.Contains(PromptTemplates.ExplainPrompt("Turkish"), "(in Turkish)");
        }

        [TestMethod]
        public void ExplainLine_AsksAConnectedAgent()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "explain.json")));
            foreach (var c in root["pick"]!)
            {
                var installed = c["installed"]!.Select(x => (string)x!).ToList();
                Assert.AreEqual((string?)c["expect"], AgentAsker.Pick(c["connected"]!.Select(x => (string)x!), (string?)c["first"],
                    c["order"]!.Select(x => (string)x!).ToList(), installed.Contains), (string)c["name"]!);
            }
            foreach (var c in root["command"]!)
            {
                var (args, stdIn) = AgentAsker.Command((string)c["agent"]!, "SYSTEM", "USER", "POLICY");
                CollectionAssert.AreEqual(c["args"]!.Select(x => (string)x!).ToArray(), args.ToArray(), (string)c["agent"]!);
                Assert.AreEqual((string)c["stdin"]!, stdIn, (string)c["agent"]!);
            }
            foreach (var c in root["answer"]!)
            {
                var result = new CliResult((int)c["code"]!, (string)c["output"]!, (string)c["stdout"]!);
                if (c["error"] == null)
                {
                    Assert.AreEqual((string)c["expect"]!, AgentAsker.ReadAnswer((string)c["agent"]!, result), (string)c["name"]!);
                    continue;
                }
                var ex = Assert.ThrowsExactly<AgentConfigException>(() => AgentAsker.ReadAnswer((string)c["agent"]!, result), (string)c["name"]!);
                Assert.AreEqual((string)c["error"]!, ex.Message, (string)c["name"]!);
            }
        }

        [TestMethod]
        public void ExplainLine_AgyForgetsTheQuestionAndRunsInAnEmptyFolder()
        {
            const string id = "6f350aa8-6ad5-4b71-a9a4-6744551d9b0f";
            string home = Path.Combine(Path.GetTempPath(), "gc-ask-" + Guid.NewGuid().ToString("N"));
            try
            {
                var cli = new AskCli("{\"conversation_id\":\"" + id + "\",\"status\":\"SUCCESS\",\"response\":\"It sorts.\\n\"}");
                Assert.AreEqual("It sorts.", AgentAsker.Ask(cli, "agy", "s", "u", home));
                Assert.AreEqual(Path.Combine(home, "ask"), cli.WorkingDirectory);
                Assert.IsTrue(cli.Cleaned.Wait(5000), "the conversation is removed");
                CollectionAssert.AreEqual(new[] { "conversations", "clean", "--yes", id }, cli.Cleaned.Result.ToArray());
                Assert.AreEqual(0, Directory.GetFileSystemEntries(Path.Combine(home, "ask")).Length);
            }
            finally
            {
                if (Directory.Exists(home)) Directory.Delete(home, true);
            }
        }

        [TestMethod]
        public void Cli_StdInReachesTheToolAsUtf8()
        {
            var cli = new ProcessAgentCli(Path.GetTempPath());
            string cmd = Path.Combine(Environment.SystemDirectory, "findstr.exe");
            var r = cli.Run(cmd, new[] { "x" }, new CliOptions { StdIn = "x \"ğüş\" %PATH% & y\nother\n" });
            Assert.AreEqual("x \"ğüş\" %PATH% & y", r.StdOut.Trim());
        }

        private sealed class AskCli : IAgentCli
        {
            private readonly string _answer;
            private readonly System.Threading.Tasks.TaskCompletionSource<IReadOnlyList<string>> _cleaned = new();
            public string? WorkingDirectory;
            public AskCli(string answer) { _answer = answer; }
            public System.Threading.Tasks.Task<IReadOnlyList<string>> Cleaned => _cleaned.Task;
            public string? Find(string name) => name + ".exe";
            public CliResult Run(string path, IReadOnlyList<string> args, CliOptions? options = null)
            {
                if (options == null)
                {
                    _cleaned.SetResult(args);
                    return new CliResult(0, string.Empty);
                }
                WorkingDirectory = options.WorkingDirectory;
                return new CliResult(0, _answer);
            }
        }

        [TestMethod]
        public void UserMessage_OtherFilesFitTheBudget()
        {
            var picked = LlmClient.PickOtherFiles(new[]
            {
                ("a", new string('a', 30000)),
                ("too big now", new string('b', 20000)), // 30000 + 20000 > 40000: left out
                ("c", new string('c', 10000)),           // still fits
                ("d", "d"),                              // the budget is used up
            });
            CollectionAssert.AreEqual(new[] { "a", "c" }, picked.Select(f => f.Path).ToArray());
        }

        [TestMethod]
        public void Usage_AgyRunsOnceForTheIdeAndTheCli()
        {
            var first = (JObject)JObject.Parse(File.ReadAllText(SharedPath("testcases", "usage.json")))["agy"]![0]!;
            var cli = new AgyCli((string)first["text"]!);
            var agents = new[]
            {
                new AgentStatus("antigravity", "Antigravity", AgentState.Connected, "a"),
                new AgentStatus("agy", "Antigravity CLI", AgentState.Different, "b"),
                new AgentStatus("gemini", "Gemini CLI", AgentState.Connected, "c"),
                new AgentStatus("codex", "Codex", AgentState.Off, "d"),
            };
            var message = AgentUsage.Message(agents, cli, Path.GetTempPath(), "agy-cli",
                DateTimeOffset.FromUnixTimeMilliseconds((long)first["nowMs"]!));
            Assert.AreEqual(1, cli.Runs, "one run for both");
            var list = (JArray)message["agents"]!;
            CollectionAssert.AreEqual(new[] { "agy", "antigravity", "gemini" }, list.Select(a => (string)a["id"]!).ToArray());
            Assert.AreEqual(2, ((JArray)list[0]["groups"]!).Count);
            Assert.AreEqual(2, ((JArray)list[1]["groups"]!).Count);
            Assert.AreEqual(true, (bool)list[2]["unavailable"]!);
        }

        [TestMethod]
        public void Usage_AgentsFollowTheOrderTheUserConnectedThem()
        {
            var first = (JObject)JObject.Parse(File.ReadAllText(SharedPath("testcases", "usage.json")))["agy"]![0]!;
            var cli = new AgyCli((string)first["text"]!);
            var agents = new[]
            {
                new AgentStatus("antigravity", "Antigravity", AgentState.Connected, "a"),
                new AgentStatus("agy", "Antigravity CLI", AgentState.Connected, "b"),
                new AgentStatus("gemini", "Gemini CLI", AgentState.Connected, "c"),
            };
            var message = AgentUsage.Message(agents, cli, Path.GetTempPath(), null,
                DateTimeOffset.FromUnixTimeMilliseconds((long)first["nowMs"]!), new[] { "gemini", "agy" });
            CollectionAssert.AreEqual(new[] { "gemini", "agy", "antigravity" }, ((JArray)message["agents"]!).Select(a => (string)a["id"]!).ToArray());
        }

        private sealed class AgyCli : IAgentCli
        {
            private readonly string _output;
            public int Runs;
            public AgyCli(string output) { _output = output; }
            public string? Find(string name) => name == "agy" ? "agy.exe" : null;
            public CliResult Run(string path, IReadOnlyList<string> args, CliOptions? options = null)
            {
                Runs++;
                CollectionAssert.AreEqual(AgentUsage.AgyArgs.ToArray(), args.ToArray());
                return new CliResult(0, _output);
            }
        }

        [TestMethod]
        public void Models()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "models.json")));
            foreach (var c in root["parse"]!) AssertJson(c["expect"]!, ModelCatalog.Parse(c["body"]), (string)c["name"]!);
        }

        [TestMethod]
        public void History()
        {
            var root = JObject.Parse(File.ReadAllText(SharedPath("testcases", "history.json")));
            foreach (var c in root["parse"]!) AssertJson(c["expect"]!, HistoryStore.Parse((string)c["text"]!), (string)c["name"]!);
            foreach (var c in root["add"]!)
            {
                var data = HistoryStore.AddPlan(new JObject { ["version"] = 1, ["plans"] = c["plans"]!.DeepClone() }, c["add"]!);
                AssertJson(c["expect"]!, new JArray(((JArray)data["plans"]!).Select(p => p["id"])), (string)c["name"]!);
                if (c["expectFirstSummary"] != null) Assert.AreEqual((string)c["expectFirstSummary"]!, (string)data["plans"]![0]!["summary"]!, (string)c["name"]!);
            }
            foreach (var c in root["runs"]!)
            {
                Assert.AreEqual((int)c["expect"]!, (int)HistoryStore.Parse(new JObject { ["plans"] = new JArray(c["plan"]!) }.ToString())["plans"]![0]!["runs"]!, (string)c["name"]!);
            }
            foreach (var c in root["recall"]!)
            {
                var mode = Enum.Parse<GhostMode>((string)c["mode"]!, true);
                Assert.AreEqual((string)c["expect"]!, HistoryStore.RecallMode(mode, (int)c["runs"]!).ToString().ToLowerInvariant(), $"recall {c["mode"]} {c["runs"]}");
            }
            foreach (var c in root["message"]!)
            {
                var msg = HistoryStore.Message(new JObject { ["plans"] = c["plans"]!.DeepClone() }, c["openRoots"]!.Select(r => (string)r!), (bool)c["caseInsensitive"]!);
                AssertJson(c["expect"]!, msg["plans"]!, (string)c["name"]!);
            }
            // A plan started again keeps its entry and counts its finished runs; a stopped run does not count.
            var again = new Plan { Summary = "s", Steps = { new PlanStep { File = "a.cs" } } };
            Assert.AreEqual(3, (int)HistoryStore.Entry(again, "/p", "api", "finished", 1, 0, "keep", 2)["runs"]!);
            Assert.AreEqual(2, (int)HistoryStore.Entry(again, "/p", "api", "stopped", 0, 0, "keep", 2)["runs"]!);
            Assert.AreEqual("keep", (string)HistoryStore.Entry(again, "/p", "api", "stopped", 0, 0, "keep", 2)["id"]!);
            Assert.AreEqual(1, (int)HistoryStore.Entry(again, "/p", "api", "finished", 1, 0)["runs"]!);
            var many = new JObject { ["version"] = 1, ["plans"] = new JArray() };
            for (int i = 0; i < HistoryStore.Keep + 5; i++)
            {
                many = HistoryStore.AddPlan(many, new JObject { ["id"] = "p" + i, ["steps"] = new JArray(new JObject { ["kind"] = "type", ["file"] = "a.js" }) });
            }
            Assert.AreEqual(HistoryStore.Keep, ((JArray)many["plans"]!).Count, "only the newest are kept");
            Assert.AreEqual("p" + (HistoryStore.Keep + 4), (string)many["plans"]![0]!["id"]!);
        }
    }
}
