using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using GhostCoder.Core.Models;
using GhostCoder.Core.Session;
using GhostCoder.Core.Stats;

namespace GhostCoder.Tests
{
    [TestClass]
    public class StatsTests
    {
        private static SessionSummary Summary(long chars) => new SessionSummary
        {
            Agent = "api", Outcome = "finished", Steps = 1, Chars = chars, Lines = 1, ActiveSeconds = 2, Seconds = 3
        };

        private static readonly DateTime Now = new DateTime(2026, 10, 21, 12, 0, 0, DateTimeKind.Local);

        [TestMethod]
        public async Task Session_ReportsWhatTheUserTyped_MistakesOncePerMistake_AndSkips()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\app.js";
            host.Files[file] = "";
            long clock = 1000;
            var session = new GhostSession(host) { Clock = () => clock };
            var ended = new List<SessionSummary>();
            session.SessionEnded += ended.Add;

            var plan = new Plan
            {
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "a", Code = "let a = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "b", Code = "foo(bar);" }
                }
            };
            Assert.AreEqual("api", session.Agent, "before any plan");
            await session.StartAsync(plan, @"C:\Proj", agent: "mcp");
            Assert.AreEqual("mcp", session.Agent, "the panel shows who made the plan");

            async Task Type(string text)
            {
                foreach (char ch in text)
                {
                    clock += 200;
                    int at = session.CurrentStepState!.End;
                    await host.InsertTextAsync(file, at, ch.ToString());
                    await session.OnDocumentChangedAsync(file, at, 0, ch.ToString());
                }
            }

            // Step 1: a wrong key, two more keys while still wrong (one mistake), fixed with backspace, then done.
            await Type("let x");
            await Type("yz");
            for (int i = 0; i < 3; i++)
            {
                clock += 200;
                int at = session.CurrentStepState!.End - 1;
                await host.DeleteTextAsync(file, at, 1);
                await session.OnDocumentChangedAsync(file, at, 1, "");
            }
            await Type("a = 1;");
            Assert.AreEqual(1, session.CurrentStepIndex);
            Assert.AreEqual(1, session.Stats.Errors, "a mistake counts once, not per key");

            // Step 2: typed part of it after a long pause, then skipped.
            clock += 60_000;
            await Type("foo(b");
            await session.SkipCurrentStepAsync();

            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(1, ended.Count, "SessionEnded is raised once");
            var s = ended[0];
            Assert.AreEqual("mcp", s.Agent);
            Assert.AreEqual("finished", s.Outcome);
            Assert.AreEqual(2, s.Steps);
            Assert.AreEqual(1, s.SkippedSteps);
            Assert.AreEqual(7 + 5, s.Chars, "step 1 in full without whitespace (leta=1;) + what was typed of step 2 (foo(b)");
            Assert.AreEqual(1, s.Lines);
            Assert.AreEqual(1, s.Mistakes);
            // 16 edits in step 1 and 5 in step 2, 200 ms apart; the minute-long pause is not active time.
            Assert.AreEqual((15 + 4) * 200 / 1000, s.ActiveSeconds);

            await session.StopAsync();
            Assert.AreEqual(1, ended.Count, "stopping a finished session reports nothing");
        }

        [TestMethod]
        public async Task Session_StoppedOrReplaced_IsReportedAsStopped()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\app.js";
            host.Files[file] = "";
            var session = new GhostSession(host);
            var ended = new List<SessionSummary>();
            session.SessionEnded += ended.Add;
            Plan MakePlan() => new Plan { Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.Type, File = file, Title = "a", Code = "a();" } } };

            await session.StartAsync(MakePlan(), @"C:\Proj");
            await session.StartAsync(MakePlan(), @"C:\Proj"); // an agent sends a new plan
            await session.StopAsync();

            CollectionAssert.AreEqual(new[] { "stopped", "stopped" }, ended.Select(e => e.Outcome).ToArray());
        }

        [TestMethod]
        public async Task File_ConcurrentWriters_LoseNothing_AndLeaveNoLockOrTempFiles()
        {
            string dir = Path.Combine(Path.GetTempPath(), "gc-stats-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(dir, "sub", "stats.json");
            try
            {
                var first = await StatsFile.RecordSessionAsync(Summary(10), file, Now);
                Assert.IsNull(first.MovedAside);

                await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => Task.Run(() => StatsFile.RecordSessionAsync(Summary(1), file, Now))));
                var day = StatsFile.Load(file).Days["2026-10-21"];
                Assert.AreEqual(11, day.Sessions);
                Assert.AreEqual(20, day.Chars);
                Assert.IsFalse(File.Exists(file + ".lock"));
                Assert.AreEqual(0, Directory.GetFiles(Path.GetDirectoryName(file)!, "*.tmp").Length);
            }
            finally
            {
                Directory.Delete(dir, true);
            }
        }

        [TestMethod]
        public async Task File_StaleLockIsTakenOver_FreshLockIsRespected()
        {
            string dir = Path.Combine(Path.GetTempPath(), "gc-stats-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(dir, "stats.json");
            Directory.CreateDirectory(dir);
            try
            {
                File.WriteAllText(file + ".lock", "");
                File.SetLastWriteTimeUtc(file + ".lock", DateTime.UtcNow.AddMinutes(-1));
                await StatsFile.RecordSessionAsync(Summary(1), file, Now);
                Assert.AreEqual(1, StatsFile.Load(file).Days["2026-10-21"].Sessions);

                File.WriteAllText(file + ".lock", "");
                var ex = await Assert.ThrowsExactlyAsync<IOException>(() => StatsFile.RecordSessionAsync(Summary(1), file, Now));
                StringAssert.Contains(ex.Message, "locked");
                Assert.AreEqual(1, StatsFile.Load(file).Days["2026-10-21"].Sessions);
            }
            finally
            {
                Directory.Delete(dir, true);
            }
        }

        [TestMethod]
        public async Task File_CorruptIsMovedAside_NewerVersionIsNeverOverwritten()
        {
            string dir = Path.Combine(Path.GetTempPath(), "gc-stats-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(dir, "stats.json");
            Directory.CreateDirectory(dir);
            try
            {
                File.WriteAllText(file, "{\"version\":1,\"days\":");
                var r = await StatsFile.RecordSessionAsync(Summary(5), file, Now);
                Assert.IsNotNull(r.MovedAside);
                Assert.AreEqual("{\"version\":1,\"days\":", File.ReadAllText(r.MovedAside!));
                Assert.AreEqual(1, StatsFile.Load(file).Days["2026-10-21"].Sessions);

                const string newer = "{\"version\":2,\"days\":{}}";
                File.WriteAllText(file, newer);
                var ex = await Assert.ThrowsExactlyAsync<StatsFileException>(() => StatsFile.RecordSessionAsync(Summary(1), file, Now));
                Assert.IsTrue(ex.NewerVersion);
                Assert.AreEqual(newer, File.ReadAllText(file));
            }
            finally
            {
                Directory.Delete(dir, true);
            }
        }

        [TestMethod]
        public async Task File_WrittenByEitherEditor_IsReadByTheOther()
        {
            // The shape the VS Code extension writes (src/stats.js, JSON.stringify with 1-space indent).
            string dir = Path.Combine(Path.GetTempPath(), "gc-stats-" + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(dir, "stats.json");
            Directory.CreateDirectory(dir);
            try
            {
                File.WriteAllText(file, "{\n \"version\": 1,\n \"days\": {\n  \"2026-10-21\": {\n   \"sessions\": 1,\n   \"finished\": 1,\n   \"stopped\": 0,\n   \"steps\": 2,\n   \"skippedSteps\": 0,\n   \"chars\": 30,\n   \"lines\": 2,\n   \"mistakes\": 1,\n   \"activeSeconds\": 12,\n   \"agents\": {\n    \"api\": 1\n   }\n  }\n }\n}");
                await StatsFile.RecordSessionAsync(Summary(10), file, Now);
                var day = StatsFile.Load(file).Days["2026-10-21"];
                Assert.AreEqual(2, day.Sessions);
                Assert.AreEqual(40, day.Chars);
                Assert.AreEqual(2, day.Agents["api"]);
            }
            finally
            {
                Directory.Delete(dir, true);
            }
        }
    }
}
