using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Models;
using GhostCoder.Core.Session;

namespace GhostCoder.Tests
{
    public class MockEditorHost : IGhostEditorHost
    {
        public Dictionary<string, string> Files = new Dictionary<string, string>(System.StringComparer.OrdinalIgnoreCase);
        public List<string> Messages = new List<string>();
        public string? ActiveFile;
        public int CursorOffset;

        public Task<bool> FileExistsAsync(string filePath) =>
            Task.FromResult(Files.ContainsKey(filePath));

        public Task<string?> GetDocumentTextAsync(string filePath) =>
            Task.FromResult(Files.TryGetValue(filePath, out string? t) ? t : null);

        public Task OpenFileAsync(string filePath, int? viewColumn = null)
        {
            ActiveFile = filePath;
            if (!Files.ContainsKey(filePath)) Files[filePath] = "";
            return Task.CompletedTask;
        }

        public Task SetSelectionAsync(string filePath, int offset, int length)
        {
            CursorOffset = offset;
            return Task.CompletedTask;
        }

        public Task RevealRangeAsync(string filePath, int offset, int length) => Task.CompletedTask;

        public virtual Task InsertTextAsync(string filePath, int offset, string text)
        {
            string current = Files.TryGetValue(filePath, out var c) ? c : "";
            int safeOffset = System.Math.Min(offset, current.Length);
            Files[filePath] = current.Substring(0, safeOffset) + text + current.Substring(safeOffset);
            return Task.CompletedTask;
        }

        public virtual Task DeleteTextAsync(string filePath, int offset, int length)
        {
            string current = Files.TryGetValue(filePath, out var c) ? c : "";
            if (offset < current.Length)
            {
                int safeLen = System.Math.Min(length, current.Length - offset);
                Files[filePath] = current.Substring(0, offset) + current.Substring(offset + safeLen);
            }
            return Task.CompletedTask;
        }

        public virtual Task ReplaceTextAsync(string filePath, int offset, int length, string text)
        {
            string current = Files.TryGetValue(filePath, out var c) ? c : "";
            int safeOffset = System.Math.Min(offset, current.Length);
            int safeLen = System.Math.Min(length, current.Length - safeOffset);
            Files[filePath] = current.Substring(0, safeOffset) + text + current.Substring(safeOffset + safeLen);
            return Task.CompletedTask;
        }

        public Task ShowMessageAsync(string message, string level = "info")
        {
            Messages.Add(message);
            return Task.CompletedTask;
        }

        public Task SetStatusBarMessageAsync(string message, int timeoutMs = 3000) => Task.CompletedTask;

        public List<string> SavedFiles = new List<string>();

        public Task SaveDocumentAsync(string filePath)
        {
            SavedFiles.Add(filePath);
            return Task.CompletedTask;
        }

        public void RefreshDecorations() { }
    }

    /// <summary>
    /// Behaves like the Visual Studio editor: every edit raises the document-changed
    /// notification synchronously, from inside the edit call.
    /// </summary>
    public class ReentrantEditorHost : MockEditorHost
    {
        public GhostSession? Session;

        public override async Task InsertTextAsync(string filePath, int offset, string text)
        {
            await base.InsertTextAsync(filePath, offset, text);
            if (Session != null) await Session.OnDocumentChangedAsync(filePath, offset, 0, text);
        }

        public override async Task DeleteTextAsync(string filePath, int offset, int length)
        {
            await base.DeleteTextAsync(filePath, offset, length);
            if (Session != null) await Session.OnDocumentChangedAsync(filePath, offset, length, "");
        }

        public override async Task ReplaceTextAsync(string filePath, int offset, int length, string text)
        {
            await base.ReplaceTextAsync(filePath, offset, length, text);
            if (Session != null) await Session.OnDocumentChangedAsync(filePath, offset, length, text);
        }
    }

    [TestClass]
    public class SessionTests
    {
        [TestMethod]
        public async Task TestSessionFlowAndAdvancement()
        {
            var host = new MockEditorHost();
            string appFile = @"C:\Proj\app.js";
            host.Files[appFile] = "const old = 1;\n";

            var session = new GhostSession(host);

            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.DeleteCode, File = "app.js", Title = "Delete old", Code = "const old = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = "app.js", Title = "Type new", Code = "const newCode = 2;" }
                }
            };

            await session.StartAsync(plan, @"C:\Proj", appFile);
            Assert.AreEqual(SessionState.InProgress, session.State);
            Assert.AreEqual(0, session.CurrentStepIndex);

            // 1. Delete code step: simulate user deleting it in editor
            await host.DeleteTextAsync(appFile, 0, "const old = 1;\n".Length);
            await session.OnDocumentChangedAsync(appFile, 0, "const old = 1;\n".Length, "");
            Assert.AreEqual(1, session.CurrentStepIndex, "Should advance to step 2 after code deleted");

            // 2. Type step: simulate user typing correctly
            string codeToType = "const newCode = 2;";
            int start = session.CurrentStepState!.Start;
            await host.InsertTextAsync(appFile, start, codeToType);
            await session.OnDocumentChangedAsync(appFile, start, 0, codeToType);

            Assert.AreEqual(SessionState.Finished, session.State, "Session should be finished after typing last step");
        }

        private static async Task<(GhostSession Session, MockEditorHost Host, string File)> StartDelete(string text, string code, string? newCode = null, string? anchor = null)
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\del.js";
            host.Files[file] = text;
            var session = new GhostSession(host);
            var steps = new List<PlanStep> { new PlanStep { Kind = StepKind.DeleteCode, File = "del.js", Title = "Delete", Code = code } };
            if (newCode != null) steps.Add(new PlanStep { Kind = StepKind.Type, File = "del.js", Title = "New", Code = newCode, Anchor = anchor });
            await session.StartAsync(new Plan { ProjectRoot = @"C:\Proj", Steps = steps }, @"C:\Proj", file);
            return (session, host, file);
        }

        private static async Task Delete(GhostSession session, MockEditorHost host, string file, int start, int length)
        {
            await host.DeleteTextAsync(file, start, length);
            await session.OnDocumentChangedAsync(file, start, length, "");
        }

        [TestMethod]
        public async Task DeleteCode_IsDoneOnlyWhenAllOfItIsGone()
        {
            var (session, host, file) = await StartDelete("a();\nold(1);\nb();\n", "old(1);");
            for (int left = "old(1);".Length; left > 0; left--)
            {
                Assert.AreEqual(SessionState.InProgress, session.State, $"{left} characters left");
                await Delete(session, host, file, "a();\n".Length + left - 1, 1);
            }
            Assert.AreEqual(SessionState.Finished, session.State);
        }

        [TestMethod]
        public async Task DeleteCode_TheSameLineElsewhereDoesNotKeepItOpen()
        {
            var (session, host, file) = await StartDelete("old();\nkeep();\nold();\n", "old();");
            await Delete(session, host, file, 0, "old();\n".Length);
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual("keep();\nold();\n", host.Files[file]);
        }

        [TestMethod]
        [DataRow("\n")]
        [DataRow("\r\n")]
        public async Task DeleteCode_TheNewCodeGoesWhereTheOldWas(string nl)
        {
            string text = $"{{{nl}  old();{nl}  b();{nl}}}{nl}";
            int at = 1 + nl.Length;

            // Only the text deleted: its empty line is used again.
            var (session, host, file) = await StartDelete(text, "  old();", "  neu();");
            await Delete(session, host, file, at, "  old();".Length);
            Assert.AreEqual(1, session.CurrentStepIndex);
            Assert.AreEqual($"{{{nl}  {nl}  b();{nl}}}{nl}", host.Files[file]);

            // The whole line deleted: a new one is opened there.
            (session, host, file) = await StartDelete(text, "  old();", "  neu();");
            await Delete(session, host, file, at, ("  old();" + nl).Length);
            Assert.AreEqual(1, session.CurrentStepIndex);
            Assert.AreEqual($"{{{nl}  {nl}  b();{nl}}}{nl}", host.Files[file]);
        }

        [TestMethod]
        public async Task TypeStep_AnchorNotFound_SaysSoAndContinuesAfterTheLastStep()
        {
            var (session, host, file) = await StartDelete("a();\nold();\nb();\n", "old();", "neu();", "gone();");
            await Delete(session, host, file, "a();\n".Length, "old();\n".Length);
            Assert.AreEqual(1, session.CurrentStepIndex);
            Assert.IsTrue(host.Messages.Any(m => m.Contains("\"gone();\" not found")), string.Join(" | ", host.Messages));
            Assert.AreEqual("a();\n\nb();\n", host.Files[file]);
        }

        [TestMethod]
        public async Task TabAcceptedCode_IsNotCountedAsTyped()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\tab.js";
            host.Files[file] = "";
            var session = new GhostSession(host);
            GhostCoder.Core.Stats.SessionSummary? summary = null;
            session.SessionEnded += s => summary = s;
            await session.StartAsync(new Plan { ProjectRoot = @"C:\Proj", Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.Type, File = "tab.js", Title = "t", Code = "one();\ntwo();" } } }, @"C:\Proj", file);
            await host.InsertTextAsync(file, 0, "one();\n");
            await session.OnDocumentChangedAsync(file, 0, 0, "one();\n");
            Assert.IsTrue(await session.AcceptGhostAsync());
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(6L, summary!.Chars);
            Assert.AreEqual(1L, summary.Lines);
        }

        [TestMethod]
        public async Task DeleteCode_ChangeOutsideTheMarkedCode_IsOneMistakeUntilUndone()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\app.js";
            string original = "const keep = 1;\nconst old = 2;\n";
            host.Files[file] = original;
            var session = new GhostSession(host);
            await session.StartAsync(new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.DeleteCode, File = "app.js", Title = "Delete old", Code = "const old = 2;" } },
            }, @"C:\Proj", file);
            var cur = session.CurrentStepState!;

            async Task Edit(int offset, int length, string text)
            {
                await host.ReplaceTextAsync(file, offset, length, text);
                await session.OnDocumentChangedAsync(file, offset, length, text);
            }

            await Edit(0, 0, "  "); // whitespace outside: fine
            Assert.IsFalse(cur.WrongPlaceWarning);
            await Edit(2, 0, "x"); // "  xconst keep": a real change outside
            Assert.IsTrue(cur.WrongPlaceWarning);
            Assert.AreEqual(1, session.Stats.Errors);
            await Edit(2, 1, "y");
            Assert.AreEqual(1, session.Stats.Errors, "one mistake until it is undone");
            await Edit(2, 1, ""); // back to what it was before the first wrong change
            Assert.IsFalse(cur.WrongPlaceWarning, "undone");

            await Edit(2, 0, "z");
            int start = host.Files[file].IndexOf("const old", System.StringComparison.Ordinal);
            await Edit(start, "const old = 2;\n".Length, "");
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(2, session.Stats.Errors);
            Assert.IsTrue(host.Messages.Any(m => m.Contains("outside the red area")), "told when the step ends");
        }

        [TestMethod]
        public void SetGhostMode_ChangesTheModeAndNotifiesOnce()
        {
            var session = new GhostSession(new MockEditorHost());
            int changes = 0;
            session.SessionChanged += () => changes++;

            session.SetGhostMode(GhostMode.Off);
            session.SetGhostMode(GhostMode.Off); // same mode: nothing to redraw

            Assert.AreEqual(GhostMode.Off, session.GhostMode);
            Assert.AreEqual(1, changes);
        }

        [TestMethod]
        public async Task TestSkipStepSafety()
        {
            var host = new MockEditorHost();
            string mathFile = @"C:\Proj\math.js";
            host.Files[mathFile] = "exports.old = 1;\n";

            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.DeleteFile, File = "math.js", Title = "Delete math" }
                }
            };

            await session.StartAsync(plan, @"C:\Proj");
            Assert.AreEqual(0, session.CurrentStepIndex);

            // Skip step on delete_file: MUST NOT delete the file on disk!
            await session.SkipCurrentStepAsync();

            Assert.IsTrue(host.Files.ContainsKey(mathFile), "Skip MUST NOT delete the file automatically");
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(1, session.Stats.Skipped);
        }

        [TestMethod]
        public async Task SkipTypeStep_WithSynchronousEditorEvents_AdvancesExactlyOneStep()
        {
            var host = new ReentrantEditorHost();
            string file = @"C:\Proj\app.js";
            host.Files[file] = "";
            var session = new GhostSession(host);
            host.Session = session;

            var plan = new Plan
            {
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "a", Code = "const a = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "b", Code = "const b = 2;" }
                }
            };

            await session.StartAsync(plan, @"C:\Proj");
            await session.SkipCurrentStepAsync();

            Assert.AreEqual(SessionState.InProgress, session.State, "Skipping step 1 must not also finish step 2");
            Assert.AreEqual(1, session.CurrentStepIndex);
            Assert.AreEqual(0, session.Stats.Errors, "The session's own edits must not be graded as typing");
            StringAssert.StartsWith(host.Files[file], "const a = 1;\n");
        }

        [TestMethod]
        public async Task SkipTypeStep_NextStepContinuesAfterSkippedCode()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\app.js";
            host.Files[file] = "// top\n// bottom\n";
            var session = new GhostSession(host);

            var plan = new Plan
            {
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "a", Anchor = "// top", Code = "const a = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "b", Code = "const b = 2;" }
                }
            };

            await session.StartAsync(plan, @"C:\Proj");
            await session.SkipCurrentStepAsync();
            await session.SkipCurrentStepAsync();

            Assert.AreEqual("// top\nconst a = 1;\nconst b = 2;\n// bottom\n", host.Files[file]);
        }

        [TestMethod]
        public async Task TypeStep_InCrlfFile_UsesCrlfAndCorrectOffsets()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\A.cs";
            host.Files[file] = "class A\r\n{\r\n}\r\n";
            var session = new GhostSession(host);

            var plan = new Plan
            {
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = file, Title = "x", Anchor = "{", Code = "    int x;\n    int y;" }
                }
            };

            await session.StartAsync(plan, @"C:\Proj");

            Assert.AreEqual("class A\r\n{\r\n    \r\n}\r\n", host.Files[file]);
            Assert.AreEqual("class A\r\n{\r\n    ".Length, session.CurrentStepState!.Start);

            await session.SkipCurrentStepAsync();

            Assert.AreEqual("class A\r\n{\r\n    int x;\r\n    int y;\r\n}\r\n", host.Files[file]);
            Assert.AreEqual(SessionState.Finished, session.State);
        }

        [TestMethod]
        public async Task Start_WithOriginCursor_FirstStepStartsAtCursor_AndStateIsResetBetweenSessions()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\app.js";
            host.Files[file] = "line1\nline2\nline3\n";
            var session = new GhostSession(host);

            Plan MakePlan() => new Plan
            {
                Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.Type, File = file, Title = "x", Code = "mid();" } }
            };

            await session.StartAsync(MakePlan(), @"C:\Proj", file, originCursorOffset: "line1".Length);
            Assert.AreEqual("line1\n\nline2\nline3\n", host.Files[file]);
            await session.StopAsync();

            // A new session without a cursor must not reuse the previous session's position.
            host.Files[file] = "line1\nline2\nline3\n";
            await session.StartAsync(MakePlan(), @"C:\Proj", file);
            Assert.AreEqual("line1\nline2\nline3\n", host.Files[file]);
            Assert.AreEqual(host.Files[file].Length, session.CurrentStepState!.Start);
        }

        [TestMethod]
        public async Task ResolveFilePath_RejectsPathsOutsideProjectRoot()
        {
            var host = new MockEditorHost();
            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = @"..\..\outside.cs", Title = "rel escape", Code = "int x = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = @"C:\Other\escape.cs", Title = "abs escape", Code = "int y = 2;" },
                }
            };

            await session.StartAsync(plan, @"C:\Proj");

            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(2, session.Stats.Skipped, "Paths escaping project root must be rejected/skipped");
            Assert.IsNull(host.ActiveFile, "Host must never open files outside ProjectRoot");
        }

        [TestMethod]
        public async Task OnDocumentChanged_ConcurrentRapidEdits_AreSerializedSafely()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\fast.cs";
            host.Files[file] = "";
            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = "fast.cs", Title = "step1", Code = "ab" },
                    new PlanStep { Kind = StepKind.Type, File = "fast.cs", Title = "step2", Code = "cd" },
                }
            };

            await session.StartAsync(plan, @"C:\Proj", file);
            int start = session.CurrentStepState!.Start;

            // Fire two overlapping keystroke notifications without awaiting the first
            await host.InsertTextAsync(file, start, "a");
            var t1 = session.OnDocumentChangedAsync(file, start, 0, "a");
            await host.InsertTextAsync(file, start + 1, "b");
            var t2 = session.OnDocumentChangedAsync(file, start + 1, 0, "b");
            await Task.WhenAll(t1, t2);

            Assert.AreEqual(SessionState.InProgress, session.State, "Should advance exactly one step to step2");
            Assert.AreEqual(1, session.CurrentStepIndex);
        }

        [TestMethod]
        public async Task FindAnchor_PrefersExactMatchAndClosestLine()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\anchor.cs";
            host.Files[file] = "// header\nvoid FooBar() {}\nvoid Foo() {}\nvoid Foo() {}\n";
            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = "anchor.cs", Title = "exact", Anchor = "void Foo() {}", Code = "// inside" },
                }
            };

            await session.StartAsync(plan, @"C:\Proj", file, originCursorOffset: host.Files[file].LastIndexOf("void Foo()", System.StringComparison.Ordinal));
            // Must pick the exact match nearest to cursor (line 3), not partial "void FooBar() {}" on line 1.
            Assert.IsTrue(host.Files[file].EndsWith("void Foo() {}\n\n"), host.Files[file]);
        }

        [TestMethod]
        public void HistoryStore_PreservesOptionalLastResult_AndSkinLibraryParsesLang()
        {
            var plan = new Plan
            {
                Summary = "Test recall metrics",
                Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.Type, File = "a.cs", Title = "t", Code = "x();" } }
            };
            var metrics = new GhostCoder.Core.Stats.RunMetrics { Secs = 42, Errors = 2, Wpm = 58 };
            var entry = GhostCoder.Core.Stats.HistoryStore.Entry(plan, @"C:\Proj", "api", "finished", 1, 1000, "id1", 0, metrics);
            var cleaned = GhostCoder.Core.Stats.HistoryStore.CleanPlan(entry);
            Assert.IsNotNull(cleaned);
            var parsed = GhostCoder.Core.Stats.HistoryStore.ParseRunMetrics(cleaned!["lastResult"]);
            Assert.IsNotNull(parsed);
            Assert.AreEqual(42, parsed!.Secs);
            Assert.AreEqual(2, parsed.Errors);
            Assert.AreEqual(58, parsed.Wpm);

            Assert.AreEqual("tr", GhostCoder.Core.Skins.SkinLibrary.SelectedLang(new Newtonsoft.Json.Linq.JObject { ["lang"] = "tr" }));
            Assert.AreEqual("en", GhostCoder.Core.Skins.SkinLibrary.SelectedLang(new Newtonsoft.Json.Linq.JObject { ["lang"] = "invalid" }));
            Assert.AreEqual("en", GhostCoder.Core.Skins.SkinLibrary.SelectedLang(new Newtonsoft.Json.Linq.JObject()));
        }

        [TestMethod]
        public async Task PlanGitHelper_InspectsAndResetsOnlyPlanFiles()
        {
            string baseDir = Path.Combine(Path.GetTempPath(), "ghost-coder-cs-git-" + System.Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(baseDir);
            try
            {
                Assert.IsNull(GhostCoder.Core.Stats.PlanGitHelper.SafeRelPath(baseDir, "../evil.cs"));
                Assert.AreEqual("sub/app.cs", GhostCoder.Core.Stats.PlanGitHelper.SafeRelPath(baseDir, "sub/app.cs"));

                void RunGit(string args)
                {
                    var psi = new System.Diagnostics.ProcessStartInfo("git", args)
                    {
                        WorkingDirectory = baseDir,
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };
                    using var p = System.Diagnostics.Process.Start(psi)!;
                    p.WaitForExit(8000);
                    Assert.AreEqual(0, p.ExitCode, $"git {args} failed: {p.StandardError.ReadToEnd()}");
                }

                RunGit("init");
                RunGit("config core.autocrlf false");
                RunGit("config user.email test@example.com");
                RunGit("config user.name Test");

                File.WriteAllText(Path.Combine(baseDir, "app.cs"), "int a = 1;\n");
                File.WriteAllText(Path.Combine(baseDir, "other.cs"), "int b = 2;\n");
                RunGit("add app.cs other.cs");
                RunGit("commit -m init");

                File.WriteAllText(Path.Combine(baseDir, "app.cs"), "int a = 99;\n");
                File.WriteAllText(Path.Combine(baseDir, "other.cs"), "int b = 88;\n");
                File.WriteAllText(Path.Combine(baseDir, "created.cs"), "class Created {}\n");
                File.WriteAllText(Path.Combine(baseDir, "unrelated.txt"), "keep me\n");

                var plan = new Plan
                {
                    Steps = new List<PlanStep>
                    {
                        new PlanStep { Kind = StepKind.Type, File = "app.cs", Code = "int a = 99;" },
                        new PlanStep { Kind = StepKind.CreateFile, File = "created.cs" },
                        new PlanStep { Kind = StepKind.Type, File = "../escape.cs", Code = "x" }
                    }
                };

                var status = await GhostCoder.Core.Stats.PlanGitHelper.InspectStatusAsync(baseDir, plan);
                Assert.IsTrue(status.IsGitRepo);
                Assert.IsTrue(status.CanReset);
                CollectionAssert.AreEqual(new[] { "app.cs" }, status.TrackedChanged);
                CollectionAssert.AreEqual(new[] { "created.cs" }, status.UntrackedCreated);

                // Without the copies nothing is reset.
                string blocked = Path.Combine(baseDir, "unrelated.txt");
                Assert.IsFalse((await GhostCoder.Core.Stats.PlanGitHelper.ResetFilesAsync(baseDir, status, blocked)).Ok);
                Assert.IsTrue(File.Exists(Path.Combine(baseDir, "created.cs")), "nothing reset without a backup");

                string backup = Path.Combine(baseDir, "backup");
                var res = await GhostCoder.Core.Stats.PlanGitHelper.ResetFilesAsync(baseDir, status, backup);
                Assert.IsTrue(res.Ok, res.Error);
                Assert.IsTrue(File.Exists(Path.Combine(backup, "app.cs")) && File.Exists(Path.Combine(backup, "created.cs")), "copies kept");
                Assert.AreNotEqual("int a = 1;\n", File.ReadAllText(Path.Combine(backup, "app.cs")), "the changed content");
                Assert.AreEqual("int a = 1;\n", File.ReadAllText(Path.Combine(baseDir, "app.cs")));
                Assert.IsFalse(File.Exists(Path.Combine(baseDir, "created.cs")));
                Assert.AreEqual("int b = 88;\n", File.ReadAllText(Path.Combine(baseDir, "other.cs")));
                Assert.AreEqual("keep me\n", File.ReadAllText(Path.Combine(baseDir, "unrelated.txt")));
            }
            finally
            {
                try { Directory.Delete(baseDir, true); } catch { }
            }
        }

        [TestMethod]
        [DoNotParallelize] // it keeps the thread pool busy
        public async Task PlanGitHelper_ReadsGitWhileTheThreadPoolIsBusy()
        {
            string baseDir = Path.Combine(Path.GetTempPath(), "gc_git_busy_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(baseDir);
            using var release = new System.Threading.ManualResetEventSlim();
            try
            {
                using (var p = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("git", "init -q") { WorkingDirectory = baseDir, CreateNoWindow = true })!)
                {
                    p.WaitForExit();
                    Assert.AreEqual(0, p.ExitCode);
                }
                var plan = new Plan { Steps = new List<PlanStep> { new PlanStep { Kind = StepKind.Type, File = "app.cs", Code = "x" } } };

                var inspect = GhostCoder.Core.Stats.PlanGitHelper.InspectStatusAsync(baseDir, plan);
                for (int i = 0; i < 200; i++) System.Threading.ThreadPool.QueueUserWorkItem(_ => release.Wait(6000));
                await Task.WhenAny(inspect, Task.Delay(5000));
                release.Set();
                Assert.IsTrue((await inspect).IsGitRepo);
            }
            finally
            {
                release.Set();
                try { Directory.Delete(baseDir, true); } catch { }
            }
        }

        [TestMethod]
        public async Task PreviousStep_And_ResumeStopped_WorkCleanly()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\steps.cs";
            host.Files[file] = "";
            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = "steps.cs", Title = "step1", Code = "int a = 1;" },
                    new PlanStep { Kind = StepKind.Type, File = "steps.cs", Title = "step2", Code = "int b = 2;" },
                    new PlanStep { Kind = StepKind.Type, File = "steps.cs", Title = "step3", Code = "int c = 3;" },
                }
            };

            await session.StartAsync(plan, @"C:\Proj", file);
            await session.SkipCurrentStepAsync();
            Assert.AreEqual(1, session.CurrentStepIndex);

            // Step back to step 0
            await session.PreviousStepAsync();
            Assert.AreEqual(0, session.CurrentStepIndex);
            Assert.AreEqual(SessionState.InProgress, session.State);

            // Advance to step 1, stop, then resume right from step 1
            await session.SkipCurrentStepAsync();
            Assert.AreEqual(1, session.CurrentStepIndex);
            await session.StopAsync("Paused");
            Assert.AreEqual(SessionState.StoppedByUser, session.State);
            Assert.IsTrue(session.CanResume);

            await session.ResumeStoppedAsync();
            Assert.AreEqual(SessionState.InProgress, session.State);
            Assert.AreEqual(1, session.CurrentStepIndex);
        }

        [TestMethod]
        public async Task AcceptGhost_CompletesLinesAndRecoversErrors_LinearDefault()
        {
            var host = new MockEditorHost();
            string file = @"C:\Proj\tab.scss";
            host.Files[file] = "  opacity: 0;\n";
            var session = new GhostSession(host);
            Assert.AreEqual(BracketOrder.Linear, session.BracketOrder);

            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep
                    {
                        Kind = StepKind.Type,
                        File = "tab.scss",
                        Anchor = "  opacity: 0;",
                        Title = "Tab accept",
                        Code = "  &.is-lit {\n    transform: scale(1.1);\n  }"
                    }
                }
            };

            await session.StartAsync(plan, @"C:\Proj", file);

            // TabAcceptMode.Off disables Tab accept even when GhostMode is Line
            session.TabAcceptMode = TabAcceptMode.Off;
            Assert.IsFalse(await session.AcceptGhostAsync());

            // TabAcceptMode.Word accepts a single token even when GhostMode is Line
            session.TabAcceptMode = TabAcceptMode.Word;
            Assert.IsTrue(await session.AcceptGhostAsync());
            Assert.AreEqual("  opacity: 0;\n  &\n", host.Files[file]);

            // TabAcceptMode.Line completes the rest of the line even when GhostMode is Word
            session.GhostMode = GhostMode.Word;
            session.TabAcceptMode = TabAcceptMode.Line;
            Assert.IsTrue(await session.AcceptGhostAsync());
            Assert.AreEqual("  opacity: 0;\n  &.is-lit {\n", host.Files[file]);
            session.GhostMode = GhostMode.Line;

            // Mistype on line 2, then Tab fixes typo and completes full line (without collapsing scale(1.1))
            int insAt = session.CurrentStepState!.End;
            await host.InsertTextAsync(file, insAt, "\n    trX");
            await session.OnDocumentChangedAsync(file, insAt, 0, "\n    trX");
            Assert.IsTrue(session.CurrentStepState!.MatchResult!.Error);

            Assert.IsTrue(await session.AcceptGhostAsync());
            Assert.IsFalse(session.CurrentStepState!.MatchResult!.Error);
            Assert.AreEqual("  opacity: 0;\n  &.is-lit {\n    transform: scale(1.1);\n", host.Files[file]);

            // Final line via Tab finishes step
            Assert.IsTrue(await session.AcceptGhostAsync());
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual("  opacity: 0;\n  &.is-lit {\n    transform: scale(1.1);\n  }\n", host.Files[file]);
        }

        [TestMethod]
        public async Task CssSensitiveWhitespace_CatchesFunctionAndSelectorErrors()
        {
            var rFunc = CodeMatcher.Match("transform: scale (1);", "transform: scale(1);", null, false, cssSensitive: true);
            Assert.IsTrue(rFunc.Error);
            Assert.AreEqual("No space here", rFunc.Reason);

            var rSel = CodeMatcher.Match(".section-1.circle-1.icon {", ".section-1 .circle-1 .icon {", null, false, cssSensitive: true);
            Assert.IsTrue(rSel.Error);
            Assert.AreEqual("A space is needed here", rSel.Reason);

            Assert.IsTrue(CodeMatcher.Match("& .is-lit {", "&.is-lit {", null, false, cssSensitive: true).Error);
            Assert.IsTrue(CodeMatcher.Match("opacity: 50 %;", "opacity: 50%;", null, false, cssSensitive: true).Error);
            Assert.IsTrue(CodeMatcher.Match("width: calc(100%-10px);", "width: calc(100% - 10px);", null, false, cssSensitive: true).Error);

            // Harmless formatting differences remain accepted
            Assert.IsTrue(CodeMatcher.Match("opacity:1;", "opacity: 1;", null, false, cssSensitive: true).Done);
            Assert.IsTrue(CodeMatcher.Match("rgba(255,255,255,0.4)", "rgba(255, 255, 255, 0.4)", null, false, cssSensitive: true).Done);

            // Session automatically enables cssSensitive for .scss files and Tab recovers the space error
            var host = new MockEditorHost();
            string file = @"C:\Proj\_layout.scss";
            host.Files[file] = "";
            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep { Kind = StepKind.Type, File = "_layout.scss", Title = "Selector", Code = ".section-1 .circle-1 .icon {" }
                }
            };
            await session.StartAsync(plan, @"C:\Proj", file);
            await host.InsertTextAsync(file, 0, ".section-1.");
            await session.OnDocumentChangedAsync(file, 0, 0, ".section-1.");
            Assert.IsTrue(session.CurrentStepState!.MatchResult!.Error);
            Assert.AreEqual("A space is needed here", session.CurrentStepState.MatchResult.Reason);

            Assert.IsTrue(await session.AcceptGhostAsync());
            Assert.AreEqual(SessionState.Finished, session.State);
            Assert.AreEqual(".section-1 .circle-1 .icon {", host.Files[file]);
        }

        [TestMethod]
        public async Task CrossLanguageWhitespace_CatchesStringsOperatorsXamlAndIndentedPython()
        {
            // Strings
            Assert.IsTrue(CodeMatcher.Match("var s = \"Hello,world!\";", "var s = \"Hello, world!\";").Error);
            Assert.IsTrue(CodeMatcher.Match("var s = \" \";", "var s = \"\";").Error);
            Assert.IsTrue(CodeMatcher.Match("var m = `Hi ${ name }`;", "var m = `Hi ${name}`;").Done);
            Assert.IsTrue(CodeMatcher.Match("// don't fail\nint x=1;", "// don't fail\nint x = 1;").Done);

            // C# / C++ multi-char operators, decimals, string prefixes
            Assert.IsTrue(CodeMatcher.Match("var f = x = > x + 1;", "var f = x => x + 1;").Error);
            Assert.IsTrue(CodeMatcher.Match("ptr - > show();", "ptr->show();").Error);
            Assert.IsTrue(CodeMatcher.Match("std : : vector<int> v;", "std::vector<int> v;").Error);
            Assert.IsTrue(CodeMatcher.Match("var x = obj ? . Name;", "var x = obj?.Name;").Error);
            Assert.IsTrue(CodeMatcher.Match("double pi = 3 .14;", "double pi = 3.14;").Error);
            Assert.IsTrue(CodeMatcher.Match("var s = $ \"hi\";", "var s = $\"hi\";").Error);

            // XAML / WPF markup
            Assert.IsTrue(CodeMatcher.Match("<Button Content=\"OK\"Click=\"Go\" />", "<Button Content=\"OK\" Click=\"Go\" />", null, false, false, markupSensitive: true, strictMarkup: true).Error);
            Assert.IsTrue(CodeMatcher.Match("<Button x : Name=\"Ok\" />", "<Button x:Name=\"Ok\" />", null, false, false, markupSensitive: true, strictMarkup: true).Error);

            // Indented Python step inside GhostSession (baseIndent prevents false positives on sibling lines, catches flat if-body)
            var host = new MockEditorHost();
            string pyFile = @"C:\Proj\app.py";
            host.Files[pyFile] = "def run():\n";
            var session = new GhostSession(host);
            var plan = new Plan
            {
                ProjectRoot = @"C:\Proj",
                Steps = new List<PlanStep>
                {
                    new PlanStep
                    {
                        Kind = StepKind.Type,
                        File = "app.py",
                        Anchor = "def run():",
                        Title = "Python body",
                        Code = "    x = 1\n    if x:\n        return x"
                    }
                }
            };
            await session.StartAsync(plan, @"C:\Proj", pyFile);
            int start = session.CurrentStepState!.Start;

            // Missing indent under `if x:` must error
            string badPy = "x = 1\n    if x:\n    return x";
            await host.InsertTextAsync(pyFile, start, badPy);
            await session.OnDocumentChangedAsync(pyFile, start, 0, badPy);
            Assert.IsTrue(session.CurrentStepState!.MatchResult!.Error);
            Assert.AreEqual("Wrong indentation level", session.CurrentStepState.MatchResult.Reason);

            // Correct sibling + nested indent must succeed
            string goodPy = "x = 1\n    if x:\n        return x";
            await host.ReplaceTextAsync(pyFile, start, badPy.Length, goodPy);
            await session.OnDocumentChangedAsync(pyFile, start, badPy.Length, goodPy);
            Assert.AreEqual(SessionState.Finished, session.State);
        }
    }
}
