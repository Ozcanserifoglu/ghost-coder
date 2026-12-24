using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Models;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Security;
using GhostCoder.Core.Stats;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Session
{
    public interface IGhostEditorHost
    {
        Task<bool> FileExistsAsync(string filePath);
        Task<string?> GetDocumentTextAsync(string filePath);
        Task OpenFileAsync(string filePath, int? viewColumn = null);
        Task SetSelectionAsync(string filePath, int offset, int length);
        Task RevealRangeAsync(string filePath, int offset, int length);
        Task InsertTextAsync(string filePath, int offset, string text);
        Task DeleteTextAsync(string filePath, int offset, int length);
        Task ReplaceTextAsync(string filePath, int offset, int length, string text);
        Task ShowMessageAsync(string message, string level = "info");
        Task SetStatusBarMessageAsync(string message, int timeoutMs = 3000);
        Task SaveDocumentAsync(string filePath);
        void RefreshDecorations();
    }

    public class ActiveStepState
    {
        public StepKind Kind { get; set; }
        public string FilePath { get; set; } = string.Empty;
        public int Start { get; set; }
        public int End { get; set; }
        public MatchResult? MatchResult { get; set; }
        public string? InitialSnapshot { get; set; }
        public bool WrongPlaceWarning { get; set; }
        /// <summary>delete_code: the document as it was before the change being handled.</summary>
        public string? Snapshot { get; set; }
        /// <summary>delete_code: the document before the first change outside the marked code (undoing back to it clears the warning).</summary>
        public string? GoodSnapshot { get; set; }
        /// <summary>Characters (without whitespace) Tab filled in: the statistics don't count them as typed.</summary>
        public long AcceptedChars { get; set; }
    }

    public class GhostSession
    {
        private readonly IGhostEditorHost _host;
        private readonly Dictionary<string, int> _lastEnd = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, bool> _openAbove = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<int, (Dictionary<string, int> LastEnd, Dictionary<string, bool> OpenAbove)> _stepSnapshots
            = new Dictionary<int, (Dictionary<string, int>, Dictionary<string, bool>)>();
        private readonly Dictionary<int, (string FilePath, int Start, int End, string Text)> _insertedByStep
            = new Dictionary<int, (string, int, int, string)>();

        // > 0 while the session itself is editing a document. Real editors raise their change
        // events synchronously from inside the edit call, so those events must not be treated as typing.
        private int _selfEditDepth;
        // Serializes overlapping async document-change notifications so fast typing never mutates offsets out of order.
        private readonly SemaphoreSlim _changeLock = new SemaphoreSlim(1, 1);

        // Daily stats for the running session; null when no session runs.
        private StatsTracker? _tracker;
        private int? _lastErrorAt; // buffer offset of the mistake already counted (a mistake counts once, not per key)
        private int _savedNewlines; // correctly typed newlines already saved for the current type step
        private StepCredit? _skipCredit; // what was typed in the current step before it was skipped
        private readonly Dictionary<(int Step, int Line), MistypedLine> _struggles = new Dictionary<(int, int), MistypedLine>();
        private readonly HashSet<int> _byHand = new HashSet<int>(); // type steps finished without Skip or Tab
        private JObject? _statusBeforePractice; // what an agent is told meanwhile: a practice is not its plan

        public Plan Plan { get; private set; }
        public string? ProjectRoot { get; private set; }
        public string? OriginFilePath { get; private set; }
        /// <summary>Who made the current plan (see StartAsync); kept after the session ends.</summary>
        public string Agent { get; private set; } = "api";
        public int CurrentStepIndex { get; private set; }
        /// <summary>The history entry a plan started again belongs to (its id and run count carry on); null for a new plan.</summary>
        public string? HistoryId { get; private set; }
        /// <summary>How many times that plan was typed to the end before this run.</summary>
        public int PriorRuns { get; private set; }
        /// <summary>Recall mode: the run number of this plan (hints fade with every run), or 0 when it does not apply.</summary>
        public int Recall { get; private set; }
        /// <summary>Previous finished run metrics when replaying a plan from history.</summary>
        public RunMetrics? PrevResult { get; private set; }
        /// <summary>Metrics of the run that just finished, or null if not finished.</summary>
        public RunMetrics? LastRunResult { get; private set; }
        /// <summary>True when a stopped session has unfinished steps and can be resumed right from CurrentStepIndex.</summary>
        public bool CanResume => State == SessionState.StoppedByUser && !Practice && Plan != null && CurrentStepIndex >= 0 && CurrentStepIndex < Plan.Steps.Count;
        public SessionState State { get; private set; } = SessionState.Idle;
        /// <summary>The user's own mistyped lines (MistakeStore): not a plan to resume, list or tell an agent about.</summary>
        public bool Practice { get; private set; }
        /// <summary>Tell agents which lines of their plan were mistyped (the user's setting).</summary>
        public bool ShareMistakes { get; set; } = true;
        /// <summary>The lines mistyped since the session started.</summary>
        public IReadOnlyList<MistypedLine> Struggles => _struggles.Values.ToList();
        public SessionStats Stats { get; } = new SessionStats();
        public GhostMode GhostMode { get; set; } = GhostMode.Line;
        public TabAcceptMode TabAcceptMode { get; set; } = TabAcceptMode.Line;
        public BracketOrder BracketOrder { get; set; } = BracketOrder.Linear;
        public ActiveStepState? CurrentStepState { get; private set; }
        public bool IsApplyingEdit => _selfEditDepth > 0;

        public event Action? SessionChanged;

        /// <summary>Raised once when a session finishes or stops, with its stats (saved by the host).</summary>
        public event Action<SessionSummary>? SessionEnded;

        /// <summary>Unix milliseconds; replaceable in tests.</summary>
        public Func<long> Clock { get; set; } = () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        public PlanStep? CurrentStep =>
            (Plan != null && CurrentStepIndex >= 0 && CurrentStepIndex < Plan.Steps.Count)
                ? Plan.Steps[CurrentStepIndex]
                : null;

        public GhostSession(IGhostEditorHost host)
        {
            _host = host ?? throw new ArgumentNullException(nameof(host));
            Plan = new Plan();
        }

        /// <param name="originCursorOffset">Caret offset in <paramref name="originFilePath"/>; the first anchorless
        /// "type" step in that file starts there instead of at the end of the file.</param>
        /// <param name="agent">Who made the plan (stats and panel): "api" (Ctrl+Alt+G), the agent's name from the bridge,
        /// "mcp" (an agent that did not name itself), "file" (a shared plan file) or "practice".</param>
        public async Task StartAsync(Plan plan, string? projectRoot, string? originFilePath = null, int? originCursorOffset = null, string agent = "api",
            string? historyId = null, int priorRuns = 0, bool recall = false, RunMetrics? prevResult = null, int startStepIdx = 0, bool practice = false)
        {
            if (State == SessionState.InProgress) // replaced by a new plan
            {
                EndStats("stopped");
                State = SessionState.StoppedByUser;
            }
            if (practice && !Practice) _statusBeforePractice = EndedStatus();
            Practice = practice;
            _struggles.Clear();
            _byHand.Clear();
            Plan = plan ?? throw new ArgumentNullException(nameof(plan));
            ProjectRoot = projectRoot;
            OriginFilePath = originFilePath;
            int startAt = Plan.Steps.Count > 0 ? Math.Max(0, Math.Min(startStepIdx, Plan.Steps.Count - 1)) : 0;
            CurrentStepIndex = startAt;
            CurrentStepState = null;
            _lastEnd.Clear();
            _openAbove.Clear();
            _stepSnapshots.Clear();
            _insertedByStep.Clear();
            if (!string.IsNullOrEmpty(originFilePath) && originCursorOffset.HasValue)
            {
                _lastEnd[originFilePath!] = Math.Max(0, originCursorOffset.Value);
            }
            State = SessionState.InProgress;
            Stats.Errors = 0;
            Stats.Skipped = 0;
            Stats.StartedAt = DateTime.UtcNow;
            Agent = agent;
            HistoryId = historyId;
            PriorRuns = priorRuns;
            Recall = recall ? priorRuns + 1 : 0;
            PrevResult = prevResult;
            LastRunResult = null;
            _tracker = new StatsTracker(agent, Clock());

            await BeginStepAsync(startAt);
        }

        /// <summary>Resumes a stopped session right from CurrentStepIndex.</summary>
        public async Task ResumeStoppedAsync()
        {
            if (!CanResume) return;
            State = SessionState.InProgress;
            Stats.StartedAt = DateTime.UtcNow;
            _tracker = new StatsTracker(Agent, Clock());
            _struggles.Clear(); // the ones before the stop are already saved
            await BeginStepAsync(CurrentStepIndex);
        }

        /// <summary>Steps back to the previous step (e.g. after Ctrl+Z or an accidental Skip).</summary>
        public async Task PreviousStepAsync()
        {
            if (State != SessionState.InProgress || CurrentStepIndex <= 0)
            {
                await _host.SetStatusBarMessageAsync("Ghost Coder: already at the first step.", 2000);
                return;
            }

            int targetIdx = CurrentStepIndex - 1;
            var prev = Plan.Steps[targetIdx];
            prev.Skipped = false;

            // If the previous type step's exact text is still at its recorded span (e.g. accidental Skip), clear it so
            // the user can re-type cleanly. If they already pressed Ctrl+Z, it won't match and stays untouched.
            if (prev.Kind == StepKind.Type && _insertedByStep.TryGetValue(targetIdx, out var ins) && ins.Text.Length > 0)
            {
                string doc = await _host.GetDocumentTextAsync(ins.FilePath) ?? string.Empty;
                if (ins.Start >= 0 && ins.End <= doc.Length && ins.End > ins.Start
                    && string.Equals(doc.Substring(ins.Start, ins.End - ins.Start), ins.Text, StringComparison.Ordinal))
                {
                    await SelfEditAsync(() => _host.DeleteTextAsync(ins.FilePath, ins.Start, ins.End - ins.Start));
                }
            }
            _insertedByStep.Remove(targetIdx);
            _byHand.Remove(targetIdx);

            if (_stepSnapshots.TryGetValue(targetIdx, out var snap))
            {
                _lastEnd.Clear();
                foreach (var kv in snap.LastEnd) _lastEnd[kv.Key] = kv.Value;
                _openAbove.Clear();
                foreach (var kv in snap.OpenAbove) _openAbove[kv.Key] = kv.Value;
            }

            await BeginStepAsync(targetIdx);
        }

        public async Task StopAsync(string reason = "Stopped by user.")
        {
            if (State != SessionState.InProgress) return;
            State = SessionState.StoppedByUser;
            CurrentStepState = null;
            EndStats("stopped");
            _host.RefreshDecorations();
            await _host.ShowMessageAsync($"Ghost Coder: {reason}", "info");
            SessionChanged?.Invoke();
        }

        public async Task SkipCurrentStepAsync()
        {
            if (State != SessionState.InProgress || CurrentStep == null || CurrentStepState == null)
            {
                return;
            }

            var step = CurrentStep;
            var cur = CurrentStepState;

            if (!step.Skipped)
            {
                Stats.Skipped++;
                step.Skipped = true;
                string? typed = null;
                if (cur.Kind == StepKind.Type)
                {
                    string doc = await _host.GetDocumentTextAsync(cur.FilePath) ?? string.Empty;
                    int a = Math.Min(cur.Start, doc.Length);
                    typed = doc.Substring(a, Math.Max(0, Math.Min(cur.End, doc.Length) - a));
                }
                var res = cur.MatchResult;
                _skipCredit = StatsTracker.Credit(step.Kind, step.Code, typed, res != null && res.Error ? res.ErrorAt : (int?)null, true, cur.AcceptedChars);
            }

            if (cur.Kind == StepKind.Type)
            {
                string docForSkip = await _host.GetDocumentTextAsync(cur.FilePath) ?? string.Empty;
                var res = cur.MatchResult ?? MatchForFile(cur.FilePath, "", step.Code, step.BracketPairs, docForSkip, cur.Start);
                string nl = DetectNewline(docForSkip);
                int from;
                string text;
                if (res.Holes != null && res.Holes.Count > 0)
                {
                    // Some brackets are still empty: replace the whole region (first-line indent is already there).
                    from = cur.Start;
                    text = ToNewline(System.Text.RegularExpressions.Regex.Replace(step.Code, @"^[ \t]*", ""), nl);
                }
                else
                {
                    from = res.Error ? cur.Start + res.ErrorAt : cur.End;
                    string remaining = step.Code.Substring(res.TargetIndex);
                    if (from == cur.Start)
                    {
                        // Nothing usable typed yet: the first-line indent was already inserted with the region.
                        remaining = System.Text.RegularExpressions.Regex.Replace(remaining, @"^[ \t]*", "");
                    }
                    text = ToNewline(remaining, nl);
                }
                await SelfEditAsync(() => _host.ReplaceTextAsync(cur.FilePath, from, cur.End - from, text));
                _lastEnd[cur.FilePath] = from + text.Length;
                await CompleteStepAsync();
            }
            else if (cur.Kind == StepKind.DeleteCode)
            {
                int len = cur.End - cur.Start;
                if (len > 0)
                {
                    await SelfEditAsync(() => _host.DeleteTextAsync(cur.FilePath, cur.Start, len));
                }
                _openAbove[cur.FilePath] = true;
                _lastEnd[cur.FilePath] = cur.Start;
                await CompleteStepAsync();
            }
            else if (cur.Kind == StepKind.CreateFile)
            {
                // Create empty file
                try
                {
                    string dir = Path.GetDirectoryName(cur.FilePath)!;
                    if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                    File.WriteAllText(cur.FilePath, string.Empty);
                    await CompleteStepAsync();
                }
                catch (Exception ex)
                {
                    await _host.ShowMessageAsync($"Error creating file: {ex.Message}", "error");
                }
            }
            else if (cur.Kind == StepKind.DeleteFile)
            {
                // Safety: never delete file on user's behalf
                await _host.ShowMessageAsync($"Ghost Coder: skipped without deleting {Path.GetFileName(cur.FilePath)}. You can delete it manually later.", "info");
                await CompleteStepAsync();
            }
            else if (cur.Kind == StepKind.Run)
            {
                // Safety: a command is never run on the user's behalf.
                await _host.ShowMessageAsync($"Ghost Coder: skipped without running \"{step.Code}\".", "info");
                await CompleteStepAsync();
            }
        }

        /// <summary>"Done, I ran it": the user's word is all there is about a command step.</summary>
        public Task CommandDoneAsync() =>
            State == SessionState.InProgress && CurrentStepState?.Kind == StepKind.Run ? CompleteStepAsync() : Task.CompletedTask;

        /// <summary>How each line of a practice went (MistakeStore.Settle).</summary>
        public IReadOnlyList<PracticeResult> PracticeResults() =>
            Plan.Steps.Select((s, i) => new PracticeResult(s.File ?? string.Empty, s.Code, _struggles.Values.Where(l => l.Line == s.Code).Sum(l => l.Count), _byHand.Contains(i))).ToList();

        /// <summary>
        /// Computes the replacement span and text to accept the current ghost suggestion (e.g. when pressing Tab).
        /// Returns false if no active type step or nothing to accept.
        /// </summary>
        public bool TryComputeAcceptGhost(
            string fullText,
            out int replaceStart,
            out int replaceLength,
            out string insertText,
            out int caretOffsetAfter)
        {
            replaceStart = 0;
            replaceLength = 0;
            insertText = string.Empty;
            caretOffsetAfter = 0;

            if (TabAcceptMode == TabAcceptMode.Off || State != SessionState.InProgress || CurrentStep == null || CurrentStepState == null)
            {
                return false;
            }

            var cur = CurrentStepState;
            var step = CurrentStep;
            if (cur.Kind != StepKind.Type) return false;

            if (step.BracketPairs == null)
            {
                step.BracketPairs = CodeMatcher.BracketPairs(step.Code);
            }

            int start = Math.Min(Math.Max(0, cur.Start), fullText.Length);
            int end = Math.Min(Math.Max(start, cur.End), fullText.Length);
            string typed = fullText.Substring(start, end - start);
            bool isIndent = CodeMatcher.IsIndentSensitiveFile(cur.FilePath);

            var res = cur.MatchResult ?? MatchForFile(cur.FilePath, typed, step.Code, step.BracketPairs, fullText, start);
            if (res.Done && !res.Error) return false;

            // Typed outside an unfilled bracket hole: clear stray outside text and move caret to the hole.
            if (res.Error && res.Holes != null && res.Holes.Count > 0 && res.ErrorAt > res.Holes[0].TypedAt)
            {
                replaceStart = start + res.ErrorAt;
                replaceLength = Math.Max(0, end - replaceStart);
                insertText = string.Empty;
                caretOffsetAfter = start + res.Holes[0].TypedAt;
                return replaceLength > 0;
            }

            int cut = res.Error ? Math.Min(res.ErrorAt, typed.Length) : Math.Min(res.HoleAt, typed.Length);
            replaceStart = start + cut;
            replaceLength = res.Error ? Math.Max(0, end - replaceStart) : 0;
            string before = typed.Substring(0, cut);
            bool endsWs = before.Length == 0 || char.IsWhiteSpace(before[before.Length - 1]);
            bool nested = BracketOrder == BracketOrder.OutsideIn;

            GhostMode acceptMode = TabAcceptMode == TabAcceptMode.Word ? GhostMode.Word : GhostMode.Line;
            string rawChunk = CodeMatcher.AcceptChunk(
                step.Code,
                res.TargetIndex,
                endsWs,
                acceptMode,
                isIndent,
                nested,
                step.BracketPairs,
                res.HoleClose,
                isStepStart: before.Length == 0);

            if (string.IsNullOrEmpty(rawChunk))
            {
                if (res.Error && replaceLength > 0)
                {
                    insertText = string.Empty;
                    caretOffsetAfter = replaceStart;
                    return true;
                }
                return false;
            }

            string nl = DetectNewline(fullText);
            insertText = ToNewline(rawChunk, nl);

            // Compute next caret offset via Match on the post-edit typed text so outside-in holes jump inside brackets.
            int localCut = cut;
            int localRemoveLen = res.Error ? Math.Max(0, typed.Length - localCut) : 0;
            string nextTyped = typed.Substring(0, localCut) + insertText + typed.Substring(localCut + localRemoveLen);
            var nextRes = MatchForFile(cur.FilePath, nextTyped, step.Code, step.BracketPairs, fullText, start);
            caretOffsetAfter = start + nextRes.HoleAt;
            return true;
        }

        /// <summary>Accepts the current ghost suggestion into the active type step (used by Tab command and tests).</summary>
        public async Task<bool> AcceptGhostAsync()
        {
            var cur = CurrentStepState;
            if (State != SessionState.InProgress || cur == null || cur.Kind != StepKind.Type) return false;

            string fullText = await _host.GetDocumentTextAsync(cur.FilePath) ?? string.Empty;
            if (!TryComputeAcceptGhost(fullText, out int replaceStart, out int replaceLength, out string insertText, out int caretAfter))
            {
                return false;
            }

            NoteAccepted(insertText);
            await SelfEditAsync(() => _host.ReplaceTextAsync(cur.FilePath, replaceStart, replaceLength, insertText));
            await OnDocumentChangedAsync(cur.FilePath, replaceStart, replaceLength, insertText);
            if (State == SessionState.InProgress && CurrentStepState != null && CurrentStepState.FilePath == cur.FilePath)
            {
                await _host.SetSelectionAsync(cur.FilePath, caretAfter, 0);
            }
            return true;
        }

        /// <summary>
        /// Tab is about to insert this text into the current step. Call it before the edit: the edit's change event may
        /// already complete the step.
        /// </summary>
        public void NoteAccepted(string insertText)
        {
            if (CurrentStepState != null) CurrentStepState.AcceptedChars += CodeMatcher.StripWs(insertText).Length;
        }

        public void CycleGhostMode()
        {
            GhostMode = GhostMode switch
            {
                GhostMode.Line => GhostMode.Word,
                GhostMode.Word => GhostMode.Off,
                _ => GhostMode.Line
            };

            string label = GhostMode switch
            {
                GhostMode.Line => "rest of the line",
                GhostMode.Word => "next word only",
                _ => "off (errors only)"
            };

            _ = _host.SetStatusBarMessageAsync($"Ghost Coder hint mode: {label}", 2500);
            _host.RefreshDecorations();
            SessionChanged?.Invoke();
        }

        /// <summary>The panel's hint mode picker: this session and the next ones (the mode outlives a session).</summary>
        public void SetGhostMode(GhostMode mode)
        {
            if (GhostMode == mode) return;
            GhostMode = mode;
            _host.RefreshDecorations();
            SessionChanged?.Invoke();
        }

        public async Task BeginStepAsync(int index)
        {
            if (State != SessionState.InProgress) return;

            if (index >= Plan.Steps.Count)
            {
                State = SessionState.Finished;
                CurrentStepState = null;
                EndStats("finished");
                _host.RefreshDecorations();
                await _host.ShowMessageAsync("Ghost Coder: All steps completed! Great work!", "info");
                SessionChanged?.Invoke();
                return;
            }

            CurrentStepIndex = index;
            _stepSnapshots[index] = (
                new Dictionary<string, int>(_lastEnd, StringComparer.OrdinalIgnoreCase),
                new Dictionary<string, bool>(_openAbove, StringComparer.OrdinalIgnoreCase));
            var step = Plan.Steps[index];
            _lastErrorAt = null;
            _skipCredit = null;
            _savedNewlines = 0;

            if (step.Kind == StepKind.Run)
            {
                CurrentStepState = new ActiveStepState { Kind = StepKind.Run };
                await _host.ShowMessageAsync($"▶ Run this in the terminal: {step.Code}", "info");
                _host.RefreshDecorations();
                SessionChanged?.Invoke();
                return;
            }

            string targetPath = ResolveFilePath(step.File);
            if (string.IsNullOrEmpty(targetPath))
            {
                await _host.ShowMessageAsync($"Ghost Coder: could not resolve file path \"{step.File}\". Skipping step.", "warning");
                step.Skipped = true;
                Stats.Skipped++;
                _tracker?.Step(true, new StepCredit(0, 0));
                await BeginStepAsync(index + 1);
                return;
            }

            if (step.Kind == StepKind.Type && step.BracketPairs == null)
            {
                step.BracketPairs = CodeMatcher.BracketPairs(step.Code);
            }

            CurrentStepState = new ActiveStepState
            {
                Kind = step.Kind,
                FilePath = targetPath,
                Start = 0,
                End = 0
            };

            if (step.Kind == StepKind.Type)
            {
                await BeginTypeStepAsync(step, targetPath);
            }
            else if (step.Kind == StepKind.DeleteCode)
            {
                await BeginDeleteCodeStepAsync(step, targetPath);
            }
            else
            {
                await BeginFileStepAsync(step, targetPath);
            }

            _host.RefreshDecorations();
            SessionChanged?.Invoke();
        }

        private async Task BeginTypeStepAsync(PlanStep step, string filePath)
        {
            if (!await _host.FileExistsAsync(filePath))
            {
                // Insert missing create_file step
                Plan.Steps.Insert(CurrentStepIndex, new PlanStep
                {
                    Kind = StepKind.CreateFile,
                    File = step.File,
                    Title = "Create the file",
                    Explanation = "The file for this step doesn't exist yet, so create it first."
                });
                await BeginStepAsync(CurrentStepIndex);
                return;
            }

            await _host.OpenFileAsync(filePath);
            string docText = await _host.GetDocumentTextAsync(filePath) ?? string.Empty;

            int pos = _lastEnd.TryGetValue(filePath, out int last) ? Math.Min(last, docText.Length) : docText.Length;
            bool fromAnchor = false;
            if (!string.IsNullOrEmpty(step.Anchor))
            {
                int nearLine = _lastEnd.TryGetValue(filePath, out int lastOff) ? LineNumberAtOffset(docText, Math.Min(lastOff, docText.Length)) : 0;
                int anchorLine = FindAnchorLine(docText, step.Anchor!, nearLine);
                if (anchorLine >= 0)
                {
                    pos = GetLineEndOffset(docText, anchorLine);
                    fromAnchor = true;
                }
                else
                {
                    await _host.ShowMessageAsync($"Ghost Coder: line \"{step.Anchor!.Trim()}\" not found, continuing where you left off.", "warning");
                }
            }

            string indent = System.Text.RegularExpressions.Regex.Match(step.Code, @"^[ \t]*").Value;
            bool openAbove = !fromAnchor && _openAbove.TryGetValue(filePath, out bool oa) && oa;
            _openAbove.Remove(filePath);

            // Keep the file's own line endings so CRLF files don't end up with mixed endings.
            string nl = DetectNewline(docText);
            int startPos;
            // After a delete step the new code goes where the old code was: into the line if it was left empty, else above it.
            int lineStart = LineStart(docText, pos);
            int lineEnd = LineEnd(docText, pos);
            if (openAbove && string.IsNullOrWhiteSpace(docText.Substring(lineStart, lineEnd - lineStart)))
            {
                if (docText.Substring(lineStart, lineEnd - lineStart) != indent)
                {
                    await SelfEditAsync(() => _host.ReplaceTextAsync(filePath, lineStart, lineEnd - lineStart, indent));
                }
                startPos = lineStart + indent.Length;
            }
            else if (pos >= docText.Length || docText.Length == 0)
            {
                string toInsert = (docText.EndsWith("\n") || docText.Length == 0) ? indent : nl + indent;
                await SelfEditAsync(() => _host.InsertTextAsync(filePath, docText.Length, toInsert));
                startPos = docText.Length + toInsert.Length;
            }
            else if (openAbove)
            {
                await SelfEditAsync(() => _host.InsertTextAsync(filePath, lineStart, indent + nl));
                startPos = lineStart + indent.Length;
            }
            else
            {
                await SelfEditAsync(() => _host.InsertTextAsync(filePath, pos, nl + indent));
                startPos = pos + nl.Length + indent.Length;
            }

            CurrentStepState!.Start = startPos;
            CurrentStepState.End = startPos;
            CurrentStepState.InitialSnapshot = await _host.GetDocumentTextAsync(filePath);

            await _host.SetSelectionAsync(filePath, startPos, 0);
            await _host.RevealRangeAsync(filePath, startPos, 0);

            EvaluateTypeStep(await _host.GetDocumentTextAsync(filePath) ?? string.Empty);
        }

        private async Task BeginDeleteCodeStepAsync(PlanStep step, string filePath)
        {
            if (!await _host.FileExistsAsync(filePath))
            {
                await _host.ShowMessageAsync($"Ghost Coder: {Path.GetFileName(filePath)} not found, skipping delete step.", "warning");
                await CompleteStepAsync();
                return;
            }

            await _host.OpenFileAsync(filePath);
            string text = await _host.GetDocumentTextAsync(filePath) ?? string.Empty;

            int near = _lastEnd.TryGetValue(filePath, out int last) ? last : 0;
            var found = CodeMatcher.FindLoose(text, step.Code, near);
            if (found == null)
            {
                await _host.ShowMessageAsync("Ghost Coder: the code to delete was not found, skipping.", "warning");
                await CompleteStepAsync();
                return;
            }

            // The whole lines, when nothing else is on them.
            int start = found.Start;
            int end = found.End;
            int firstLine = LineStart(text, start);
            if (string.IsNullOrWhiteSpace(text.Substring(firstLine, start - firstLine))) start = firstLine;
            int lastLineEnd = LineEnd(text, end);
            if (string.IsNullOrWhiteSpace(text.Substring(end, lastLineEnd - end)))
            {
                int newline = text.IndexOf('\n', lastLineEnd);
                end = newline >= 0 ? newline + 1 : text.Length;
            }

            CurrentStepState!.Start = start;
            CurrentStepState.End = end;
            CurrentStepState.InitialSnapshot = text;
            CurrentStepState.Snapshot = text;

            await _host.SetSelectionAsync(filePath, start, 0);
            await _host.RevealRangeAsync(filePath, start, end - start);
        }

        private async Task BeginFileStepAsync(PlanStep step, string filePath)
        {
            bool exists = await _host.FileExistsAsync(filePath);
            bool wantExists = step.Kind == StepKind.CreateFile;

            if (exists == wantExists)
            {
                await _host.SetStatusBarMessageAsync($"Ghost Coder: {Path.GetFileName(filePath)} {(wantExists ? "already exists" : "is already gone")}, skipping.");
                await CompleteStepAsync();
                return;
            }

            string actionMsg = wantExists
                ? $"📄 Create this file: {step.File}"
                : $"🗑️ Delete this file: {step.File}";
            await _host.ShowMessageAsync(actionMsg, "info");
        }

        public async Task OnFileCreatedOrDeletedAsync(string filePath)
        {
            if (State != SessionState.InProgress || CurrentStep == null || CurrentStepState == null)
                return;

            string norm = PathValidator.Normalize(filePath);
            string curNorm = PathValidator.Normalize(CurrentStepState.FilePath);

            if (norm != curNorm) return;

            bool exists = await _host.FileExistsAsync(filePath);
            if (CurrentStep.Kind == StepKind.CreateFile && exists)
            {
                await CompleteStepAsync();
            }
            else if (CurrentStep.Kind == StepKind.DeleteFile && !exists)
            {
                await CompleteStepAsync();
            }
        }

        public async Task OnDocumentChangedAsync(string filePath, int changeStart, int changeLength, string insertedText)
        {
            // Must stay before the first await: the editor raises this synchronously from inside our own edits.
            if (IsApplyingEdit) return;

            await _changeLock.WaitAsync();
            try
            {
                if (IsApplyingEdit) return;
                if (State != SessionState.InProgress || CurrentStepState == null) return;

                string norm = PathValidator.Normalize(filePath);
                if (norm != PathValidator.Normalize(CurrentStepState.FilePath)) return;

                var cur = CurrentStepState;
                var step = CurrentStep;
                if (step == null) return;

                _tracker?.Input(Clock());
                string currentDoc = await _host.GetDocumentTextAsync(filePath) ?? string.Empty;

                if (cur.Kind == StepKind.Type)
                {
                    // Bulk edit outside ghost region check
                    if (insertedText.Length > 20 && (changeStart < cur.Start - 2 || changeStart > cur.End + 2))
                    {
                        await StopAsync("Document modified outside Ghost Coder session.");
                        return;
                    }

                    var adj = CodeMatcher.AdjustRegion(new TextRegion(cur.Start, cur.End), changeStart, changeStart + changeLength, insertedText.Length);
                    cur.Start = adj.Start;
                    cur.End = adj.End;

                    EvaluateTypeStep(currentDoc);
                    await MaybeSaveAfterLineAsync(filePath, currentDoc);

                    if (cur.MatchResult != null && cur.MatchResult.Done && !cur.MatchResult.Error)
                    {
                        _lastEnd[filePath] = cur.End;
                        await CompleteStepAsync();
                    }
                }
                else if (cur.Kind == StepKind.DeleteCode)
                {
                    // A real change outside the marked code (whitespace doesn't count): one mistake, a warning until it is
                    // undone. Like the VS Code extension; the offsets are in the document before this change.
                    string before = cur.Snapshot ?? currentDoc;
                    bool outside = changeStart + changeLength <= cur.Start || changeStart >= cur.End;
                    int from = Math.Min(Math.Max(0, changeStart), before.Length);
                    string removed = before.Substring(from, Math.Min(changeLength, before.Length - from));
                    if (outside && (removed.Trim().Length > 0 || insertedText.Trim().Length > 0) && !cur.WrongPlaceWarning)
                    {
                        cur.WrongPlaceWarning = true;
                        cur.GoodSnapshot = before;
                        Stats.Errors++;
                        _tracker?.Mistake();
                    }
                    if (cur.WrongPlaceWarning && currentDoc == cur.GoodSnapshot) cur.WrongPlaceWarning = false; // undone with Ctrl+Z
                    cur.Snapshot = currentDoc;

                    // Done when nothing is left of the marked code. Its place is followed, not searched for: half of it
                    // deleted is not done, and the same code somewhere else doesn't matter.
                    var left = CodeMatcher.AdjustRegion(new TextRegion(cur.Start, cur.End), changeStart, changeStart + changeLength, insertedText.Length);
                    cur.Start = Math.Min(left.Start, currentDoc.Length);
                    cur.End = Math.Min(left.End, currentDoc.Length);
                    if (string.IsNullOrWhiteSpace(currentDoc.Substring(cur.Start, cur.End - cur.Start)))
                    {
                        _openAbove[filePath] = true;
                        _lastEnd[filePath] = cur.Start;
                        if (cur.WrongPlaceWarning)
                        {
                            await _host.ShowMessageAsync("Ghost Coder: you also changed something outside the red area, you may want to check it.", "warning");
                        }
                        await CompleteStepAsync();
                    }
                }

                _host.RefreshDecorations();
                SessionChanged?.Invoke();
            }
            finally
            {
                _changeLock.Release();
            }
        }

        private static int CountNewlines(string s)
        {
            int n = 0;
            for (int i = 0; i < s.Length; i++) if (s[i] == '\n') n++;
            return n;
        }

        private async Task MaybeSaveAfterLineAsync(string filePath, string fullText)
        {
            var cur = CurrentStepState;
            var res = cur?.MatchResult;
            if (cur == null || res == null || res.Error) return;
            int start = Math.Min(cur.Start, fullText.Length);
            int end = Math.Min(cur.End, fullText.Length);
            string typed = end >= start ? fullText.Substring(start, end - start) : string.Empty;
            int correctEnd = res.Done ? typed.Length : Math.Min(Math.Max(0, res.HoleAt), typed.Length);
            int lines = CountNewlines(typed.Substring(0, correctEnd));
            if (lines <= _savedNewlines) return;
            _savedNewlines = lines;
            await _host.SaveDocumentAsync(filePath);
        }

        private static MatchResult MatchForFile(string filePath, string typed, string target, Dictionary<int, int>? pairs, string fullText, int startOffset)
        {
            return CodeMatcher.Match(
                typed,
                target,
                pairs,
                indentSensitive: CodeMatcher.IsIndentSensitiveFile(filePath),
                cssSensitive: CodeMatcher.IsCssSensitiveFile(filePath),
                markupSensitive: CodeMatcher.IsMarkupSensitiveFile(filePath),
                strictMarkup: CodeMatcher.IsStrictMarkupFile(filePath),
                shellSensitive: CodeMatcher.IsShellSensitiveFile(filePath),
                baseIndent: CodeMatcher.BaseIndentAt(fullText, startOffset));
        }

        private void EvaluateTypeStep(string fullText)
        {
            var cur = CurrentStepState;
            var step = CurrentStep;
            if (cur == null || step == null) return;

            int start = Math.Min(cur.Start, fullText.Length);
            int end = Math.Min(cur.End, fullText.Length);
            string typed = (end >= start) ? fullText.Substring(start, end - start) : string.Empty;

            cur.MatchResult = MatchForFile(cur.FilePath, typed, step.Code, step.BracketPairs, fullText, start);

            if (cur.MatchResult.Error)
            {
                int at = cur.Start + cur.MatchResult.ErrorAt;
                if (_lastErrorAt != at)
                {
                    Stats.Errors++;
                    _tracker?.Mistake();
                    NoteMistake(step, LineExplainer.CurrentLine(step.Code, cur.MatchResult.TargetIndex));
                    _lastErrorAt = at;
                }
            }
            else
            {
                _lastErrorAt = null;
            }
        }

        /// <summary>Remembers which line of the plan was mistyped (for practising, and the agent's status).</summary>
        private void NoteMistake(PlanStep step, CodeLine line)
        {
            var key = (CurrentStepIndex, line.Number);
            if (_struggles.TryGetValue(key, out var known)) known.Count++;
            else _struggles[key] = new MistypedLine(step.File ?? Path.GetFileName(CurrentStepState!.FilePath), line.Text, 1);
        }

        private async Task CompleteStepAsync()
        {
            var cur = CurrentStepState;
            if (cur != null && cur.Kind == StepKind.Type && cur.AcceptedChars == 0 && CurrentStep?.Skipped == false) _byHand.Add(CurrentStepIndex);
            if (cur != null && (cur.Kind == StepKind.Type || cur.Kind == StepKind.DeleteCode))
                await _host.SaveDocumentAsync(cur.FilePath);
            var done = CurrentStep;
            if (done != null)
            {
                var credit = done.Skipped
                    ? _skipCredit ?? new StepCredit(0, 0)
                    : StatsTracker.Credit(done.Kind, done.Code, null, null, false, cur?.AcceptedChars ?? 0);
                _tracker?.Step(done.Skipped, credit);
            }
            if (done != null && cur != null && cur.Kind == StepKind.Type && cur.End > cur.Start)
            {
                string docText = await _host.GetDocumentTextAsync(cur.FilePath) ?? string.Empty;
                if (cur.Start >= 0 && cur.End <= docText.Length)
                {
                    _insertedByStep[CurrentStepIndex] = (cur.FilePath, cur.Start, cur.End, docText.Substring(cur.Start, cur.End - cur.Start));
                }
            }
            await BeginStepAsync(CurrentStepIndex + 1);
        }

        private void EndStats(string outcome)
        {
            var tracker = _tracker;
            _tracker = null;
            if (tracker != null)
            {
                var summary = tracker.End(outcome, Clock());
                if (outcome == "finished")
                {
                    int secs = Math.Max(0, (int)Math.Round((DateTime.UtcNow - Stats.StartedAt).TotalSeconds));
                    long wpmSecs = summary.ActiveSeconds >= 2 ? summary.ActiveSeconds : secs;
                    int wpm = summary.Chars >= 10 && wpmSecs >= 2
                        ? Math.Max(1, Math.Min(300, (int)Math.Round((summary.Chars / 5.0) / (wpmSecs / 60.0))))
                        : 0;
                    LastRunResult = new RunMetrics { Secs = secs, Errors = Stats.Errors, Wpm = wpm };
                }
                SessionEnded?.Invoke(summary);
            }
        }

        private async Task SelfEditAsync(Func<Task> edit)
        {
            _selfEditDepth++;
            try
            {
                await edit();
            }
            finally
            {
                _selfEditDepth--;
            }
        }

        private static string DetectNewline(string text) =>
            text.Contains("\r\n") ? "\r\n" : "\n";

        private static string ToNewline(string code, string nl) =>
            nl == "\n" ? code : code.Replace("\r\n", "\n").Replace("\n", nl);

        /// <summary>For ghost_coder_status. During a practice and after it: how the last plan went.</summary>
        public object GetStatus()
        {
            if (Practice)
            {
                var before = (JObject)(_statusBeforePractice ?? new JObject { ["state"] = "idle" }).DeepClone();
                if (!ShareMistakes) before.Remove("struggledLines");
                return before;
            }
            if (State == SessionState.InProgress && CurrentStep != null)
            {
                return new
                {
                    state = "in_progress",
                    step = CurrentStepIndex + 1,
                    totalSteps = Plan.Steps.Count,
                    currentStep = new
                    {
                        kind = CurrentStep.Kind.ToWire(),
                        title = CurrentStep.Title,
                        file = CurrentStep.File
                    },
                    errorsSoFar = Stats.Errors,
                    skippedSoFar = Stats.Skipped
                };
            }

            var ended = EndedStatus();
            if (!ShareMistakes) ended.Remove("struggledLines");
            return ended;
        }

        private JObject EndedStatus()
        {
            var status = new JObject
            {
                ["state"] = State.ToWire(),
                ["totalSteps"] = Plan.Steps.Count,
                ["errors"] = Stats.Errors,
                ["skipped"] = Stats.Skipped
            };
            // Only to the agent whose plan it was: not the lines of the user's own plans.
            if (Agent != "api" && Agent != "file")
            {
                var lines = MistakeStore.Struggled(_struggles.Values);
                if (lines.Count > 0) status["struggledLines"] = lines;
            }
            return status;
        }

        private string ResolveFilePath(string? file)
        {
            if (string.IsNullOrEmpty(file))
            {
                return OriginFilePath ?? string.Empty;
            }

            if (!string.IsNullOrEmpty(ProjectRoot))
            {
                return PathValidator.IsSafePath(ProjectRoot!, file!, out string resolved)
                    ? resolved
                    : string.Empty;
            }

            return Path.IsPathRooted(file) ? file! : string.Empty;
        }

        private static int LineStart(string text, int offset) =>
            offset <= 0 ? 0 : text.LastIndexOf('\n', Math.Min(offset, text.Length) - 1) + 1;

        /// <summary>The end of the line's text: before its "\r\n" or "\n".</summary>
        private static int LineEnd(string text, int offset)
        {
            int newline = offset >= text.Length ? -1 : text.IndexOf('\n', offset);
            int end = newline < 0 ? text.Length : newline;
            return end > offset && text[end - 1] == '\r' ? end - 1 : end;
        }

        private static int LineNumberAtOffset(string text, int offset)
        {
            int line = 0;
            int limit = Math.Min(Math.Max(0, offset), text.Length);
            for (int i = 0; i < limit; i++) if (text[i] == '\n') line++;
            return line;
        }

        private static int FindAnchorLine(string text, string anchor, int nearLine = 0)
        {
            string want = CodeMatcher.StripWs(anchor);
            if (string.IsNullOrEmpty(want)) return -1;

            string[] lines = text.Split('\n');
            var exact = new List<int>();
            var partial = new List<int>();
            for (int i = 0; i < lines.Length; i++)
            {
                string s = CodeMatcher.StripWs(lines[i]);
                if (string.IsNullOrEmpty(s)) continue;
                if (s == want) exact.Add(i);
                else if (s.Contains(want)) partial.Add(i);
            }
            var pool = exact.Count > 0 ? exact : partial;
            if (pool.Count == 0) return -1;
            int best = pool[0];
            double bestScore = Math.Abs(best - nearLine) + (best < nearLine ? 0.5 : 0.0);
            for (int i = 1; i < pool.Count; i++)
            {
                int l = pool[i];
                double score = Math.Abs(l - nearLine) + (l < nearLine ? 0.5 : 0.0);
                if (score < bestScore)
                {
                    best = l;
                    bestScore = score;
                }
            }
            return best;
        }

        private static int GetLineEndOffset(string text, int lineIndex)
        {
            string[] lines = text.Split('\n');
            int off = 0;
            for (int i = 0; i <= lineIndex && i < lines.Length; i++)
            {
                if (i == lineIndex)
                {
                    return off + lines[i].TrimEnd('\r').Length;
                }
                off += lines[i].Length + 1; // +1 for '\n'
            }
            return text.Length;
        }
    }
}
