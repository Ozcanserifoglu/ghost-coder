using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using GhostCoder.Core.Models;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Session;
using GhostCoder.Core.Stats;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    /// <summary>Mistyped lines, the "run" step and plans as files: the shared cases, and the same behaviour as test/practice.test.js.</summary>
    [TestClass]
    public class PracticeTests
    {
        private static JObject Cases(string file)
        {
            string path = Path.Combine(AppContext.BaseDirectory, "shared", "testcases", file + ".json");
            return JsonConvert.DeserializeObject<JObject>(File.ReadAllText(path), new JsonSerializerSettings { DateParseHandling = DateParseHandling.None })!;
        }

        private static void AssertJson(JToken expected, JToken actual, string name) =>
            Assert.AreEqual(expected.ToString(Formatting.None), actual.ToString(Formatting.None), name);

        private static List<MistypedLine> Lines(JToken? list) =>
            ((JArray)list!).Select(l => new MistypedLine((string)l[0]!, (string)l[1]!, (long)l[2]!, ((JArray)l).Count > 3 ? (long)l[3]! : 0)).ToList();

        private static JArray Rows(IEnumerable<MistypedLine> lines) => new JArray(lines.Select(l => new JArray(l.File, l.Line, l.Count, l.At)));

        [TestMethod]
        public void MistypedLines()
        {
            var root = Cases("mistakes");
            foreach (var c in root["parse"]!) AssertJson(c["expect"]!, Rows(MistakeStore.Parse((string)c["text"]!)), (string)c["name"]!);
            foreach (var c in root["add"]!) AssertJson(c["expect"]!, Rows(MistakeStore.Add(Lines(c["lines"]), Lines(c["found"]), (long)c["at"]!)), (string)c["name"]!);
            foreach (var c in root["practice"]!)
            {
                string name = (string)c["name"]!;
                var plan = MistakeStore.PracticePlan(Lines(c["lines"]));
                if (c["expect"]!.Type == JTokenType.Null)
                {
                    Assert.IsNull(plan, name);
                    continue;
                }
                AssertJson(c["expect"]!, new JArray(plan!.Steps.Select(s => new JArray(s.Title, s.Code, long.Parse(s.Explanation.Split(':', '.')[1])))), name);
                foreach (var s in plan.Steps)
                {
                    Assert.AreEqual((string)c["file"]!, s.File, name);
                    Assert.IsTrue(s.Explanation.EndsWith(". Type it without one and it leaves the list."), name);
                }
            }
            foreach (var c in root["settle"]!)
            {
                var results = c["results"]!.Select(r => new PracticeResult((string)r[0]!, (string)r[1]!, (long)r[2]!, (bool)r[3]!));
                AssertJson(c["expect"]!, Rows(MistakeStore.Settle(Lines(c["lines"]), results, (long)c["at"]!)), (string)c["name"]!);
            }
            foreach (var c in root["message"]!) AssertJson(c["expect"]!, MistakeStore.Message(Lines(c["lines"])), (string)c["name"]!);
            foreach (var c in root["struggled"]!) AssertJson(c["expect"]!, MistakeStore.Struggled(Lines(c["found"])), (string)c["name"]!);

            var lots = Enumerable.Range(0, MistakeStore.Keep + 5).Select(i => new MistypedLine("a.js", $"line{i}", 1));
            Assert.AreEqual(MistakeStore.Keep, MistakeStore.Add(new List<MistypedLine>(), lots, 1).Count);
        }

        [TestMethod]
        public async Task MistypedLines_AreWrittenForBothEditors()
        {
            string file = Path.Combine(Path.GetTempPath(), "gc-mistakes-" + Guid.NewGuid().ToString("N"), "mistakes.json");
            try
            {
                await Task.WhenAll(Enumerable.Range(0, 5).Select(i =>
                    MistakeStore.UpdateAsync(l => MistakeStore.Add(l, new[] { new MistypedLine("a.js", $"line{i}", 1), new MistypedLine("a.js", "same();", 1) }, 7), file)));
                var lines = MistakeStore.Load(file);
                Assert.AreEqual(6, lines.Count);
                Assert.AreEqual(5, lines.Single(l => l.Line == "same();").Count, "no write was lost");
                Assert.AreEqual(1, Directory.GetFiles(Path.GetDirectoryName(file)!).Length, "no lock or temp file left");
            }
            finally
            {
                Directory.Delete(Path.GetDirectoryName(file)!, true);
            }
        }

        [TestMethod]
        public void PlanFiles()
        {
            var root = Cases("planfile");
            foreach (var c in root["export"]!)
            {
                string name = (string)c["name"]!;
                if (c["error"] != null) Assert.AreEqual((string)c["error"]!, Assert.ThrowsExactly<InvalidOperationException>(() => PlanFile.Export((JObject)c["entry"]!), name).Message, name);
                else AssertJson(c["expect"]!, PlanFile.Export((JObject)c["entry"]!), name);
            }
            foreach (var c in root["parse"]!)
            {
                string name = (string)c["name"]!, text = (string)c["text"]!;
                if (c["error"] != null)
                {
                    Assert.AreEqual((string)c["error"]!, Assert.ThrowsExactly<InvalidOperationException>(() => PlanFile.Parse(text), name).Message, name);
                    continue;
                }
                var plan = PlanFile.Parse(text);
                AssertJson(c["expect"]!, new JObject
                {
                    ["task"] = plan.Task, ["summary"] = plan.Summary,
                    ["steps"] = new JArray(plan.Steps.Select(s => new JObject
                    {
                        ["kind"] = s.Kind.ToWire(), ["file"] = s.File, ["title"] = s.Title, ["explanation"] = s.Explanation, ["anchor"] = s.Anchor, ["code"] = s.Code
                    }))
                }, name);
            }
            foreach (var c in root["fileName"]!) Assert.AreEqual((string)c["expect"]!, PlanFile.FileName((string)c["task"]!, (string)c["summary"]!));
            foreach (var c in root["describe"]!)
            {
                var steps = c["steps"]!.Select(s => new PlanStep { Kind = WireNames.ParseStepKind((string)s["kind"]!), File = (string?)s["file"], Code = (string?)s["code"] ?? "" }).ToList();
                Assert.AreEqual((string)c["expect"]!, PlanFile.Describe(steps), (string)c["name"]!);
            }
            foreach (var c in root["secretFiles"]!) AssertJson(c["expect"]!, new JArray(PlanFile.SecretFilesOf(c["steps"]!)), "secret files");
        }

        private static readonly string Root = Path.Combine(Path.GetTempPath(), "gc-practice-proj");

        private static async Task TypeAsync(GhostSession session, MockEditorHost host, string file, string text)
        {
            foreach (char ch in text)
            {
                int at = session.CurrentStepState!.End;
                host.Files[file] = host.Files[file].Insert(at, ch.ToString());
                await session.OnDocumentChangedAsync(file, at, 0, ch.ToString());
            }
        }

        private static async Task EraseAsync(GhostSession session, MockEditorHost host, string file)
        {
            int at = session.CurrentStepState!.End - 1;
            host.Files[file] = host.Files[file].Remove(at, 1);
            await session.OnDocumentChangedAsync(file, at, 1, "");
        }

        [TestMethod]
        public async Task RunStep_WaitsForTheUser_AndIsNeverRun()
        {
            var host = new MockEditorHost();
            var session = new GhostSession(host);
            Plan TwoCommands() => new Plan { Steps = { new PlanStep { Kind = StepKind.Run, Title = "Build", Code = "npm run build" }, new PlanStep { Kind = StepKind.Run, Title = "Test", Code = "npm test" } } };
            await session.StartAsync(TwoCommands(), Root);
            Assert.IsTrue(host.Messages.Any(m => m.Contains("Run this in the terminal: npm run build")), string.Join(" | ", host.Messages));
            await session.OnDocumentChangedAsync(Path.Combine(Root, "a.js"), 0, 0, "x");
            await session.OnFileCreatedOrDeletedAsync(Path.Combine(Root, "a.js"));
            Assert.AreEqual(0, session.CurrentStepIndex, "only the user can say it ran");
            await session.CommandDoneAsync();
            Assert.AreEqual(1, session.CurrentStepIndex);
            await session.SkipCurrentStepAsync();
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(1, session.Stats.Skipped);
            await session.CommandDoneAsync(); // a late click changes nothing
            Assert.AreEqual(SessionState.Finished, session.State);
        }

        [TestMethod]
        public async Task MistypedLines_ReachTheAgent_AndAPracticeDoesNot()
        {
            string file = Path.Combine(Root, "a.js");
            var host = new MockEditorHost { Files = { [file] = "a();\n" } };
            var session = new GhostSession(host);
            JObject Status() => JObject.FromObject(session.GetStatus());
            Assert.AreEqual("idle", (string?)Status()["state"]);

            await session.StartAsync(new Plan { Steps = { new PlanStep { File = "a.js", Title = "T", Code = "const total = 1;\nreport(total);" } } }, Root, agent: "Claude Code");
            await TypeAsync(session, host, file, "const total = 1;\nrepx");
            await EraseAsync(session, host, file);
            await TypeAsync(session, host, file, "ort(total);");
            Assert.AreEqual(SessionState.Finished, session.State);
            AssertJson(JArray.Parse("[{\"file\":\"a.js\",\"line\":\"report(total);\",\"mistakes\":1}]"), Status()["struggledLines"]!, "the plan's own line");
            session.ShareMistakes = false;
            Assert.IsNull(Status()["struggledLines"], "not when the user keeps them private");
            session.ShareMistakes = true;

            // A practice: its result per line, and the agent still hears about its own plan.
            string practice = Path.Combine(Root, "practice.js");
            host.Files[practice] = "";
            var plan = MistakeStore.PracticePlan(new List<MistypedLine> { new("a.js", "one();", 3), new("a.js", "two();", 2), new("a.js", "three();", 1) })!;
            await session.StartAsync(plan, Root, practice, agent: "practice", practice: true);
            Assert.AreEqual("finished", (string?)Status()["state"]);
            Assert.AreEqual(1, (int?)Status()["totalSteps"]);
            await TypeAsync(session, host, practice, "one();");
            await TypeAsync(session, host, practice, "tx");
            await EraseAsync(session, host, practice);
            await TypeAsync(session, host, practice, "wo();");
            await session.SkipCurrentStepAsync();
            Assert.AreEqual(SessionState.Finished, session.State);
            CollectionAssert.AreEqual(new[] { "one(); 0 True", "two(); 1 True", "three(); 0 False" },
                session.PracticeResults().Select(r => $"{r.Line} {r.Mistakes} {r.ByHand}").ToArray());

            // Stopped: nothing to resume. The user's own plans are not told to an agent either.
            await session.StartAsync(plan, Root, practice, agent: "practice", practice: true);
            await session.StopAsync();
            Assert.IsFalse(session.CanResume);
            await session.StartAsync(new Plan { Steps = { new PlanStep { File = "a.js", Title = "T", Code = "last();" } } }, Root);
            await TypeAsync(session, host, file, "x");
            await session.StopAsync();
            Assert.AreEqual("stopped_by_user", (string?)Status()["state"]);
            Assert.IsNull(Status()["struggledLines"]);
            Assert.AreEqual(1, session.Struggles.Count, "but kept for practising");
        }
    }
}
