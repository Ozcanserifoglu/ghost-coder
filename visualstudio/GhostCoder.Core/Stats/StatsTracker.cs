using System.Linq;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Models;

namespace GhostCoder.Core.Stats
{
    /// <summary>How one session went; added to the day's record when the session ends.</summary>
    public sealed class SessionSummary
    {
        public string Agent { get; set; } = "api";
        public string Outcome { get; set; } = "stopped"; // "finished" or "stopped"
        public long Steps { get; set; }
        public long SkippedSteps { get; set; }
        public long Chars { get; set; }
        public long Lines { get; set; }
        public long Mistakes { get; set; }
        public long ActiveSeconds { get; set; }
        public long Seconds { get; set; }
    }

    public readonly struct StepCredit
    {
        public StepCredit(long chars, long lines)
        {
            Chars = chars;
            Lines = lines;
        }

        public long Chars { get; }
        public long Lines { get; }
    }

    /// <summary>
    /// Follows one session for the daily stats. Port of StatsTracker in src/stats.js;
    /// shared/testcases/stats.json keeps the two identical. Times are Unix milliseconds.
    /// </summary>
    public sealed class StatsTracker
    {
        /// <summary>A longer pause between two edits is not counted as active typing.</summary>
        public const long IdleGapMs = 30 * 1000;

        private readonly string _agent;
        private readonly long _startedAt;
        private long? _lastInputAt;
        private long _activeMs;
        private long _steps, _skippedSteps, _chars, _lines, _mistakes;

        public StatsTracker(string agent, long at)
        {
            _agent = agent;
            _startedAt = at;
        }

        public SessionSummary? Result { get; private set; }

        /// <summary>An edit by the user in the current step.</summary>
        public void Input(long at)
        {
            if (Result != null) return;
            if (_lastInputAt.HasValue && at - _lastInputAt.Value <= IdleGapMs) _activeMs += at - _lastInputAt.Value;
            _lastInputAt = at;
        }

        /// <summary>The user went wrong (counted once per mistake, not per key).</summary>
        public void Mistake()
        {
            if (Result == null) _mistakes++;
        }

        /// <summary>A step was completed or skipped; the credit comes from <see cref="Credit"/>.</summary>
        public void Step(bool skipped, StepCredit credit)
        {
            if (Result != null) return;
            _steps++;
            if (skipped) _skippedSteps++;
            _chars += credit.Chars;
            _lines += credit.Lines;
        }

        /// <summary>Ends the session ("finished" or "stopped"); later calls return the same summary.</summary>
        public SessionSummary End(string outcome, long at)
        {
            return Result ??= new SessionSummary
            {
                Agent = _agent,
                Outcome = outcome,
                Steps = _steps,
                SkippedSteps = _skippedSteps,
                Chars = _chars,
                Lines = _lines,
                Mistakes = _mistakes,
                ActiveSeconds = _activeMs / 1000,
                Seconds = (at - _startedAt) / 1000
            };
        }

        /// <summary>
        /// What the user typed themselves in a step. A typed step earns all of its code; a skipped one only what
        /// was typed correctly before skipping (up to <paramref name="errorAt"/>). Whitespace is not counted.
        /// Other kinds earn nothing. <paramref name="accepted"/>: the characters (without whitespace) Tab filled in;
        /// they are not typed, and the lines shrink in proportion.
        /// </summary>
        public static StepCredit Credit(StepKind kind, string code, string? typed, int? errorAt, bool skipped, long accepted = 0)
        {
            if (kind != StepKind.Type) return new StepCredit(0, 0);
            string t = skipped ? typed ?? string.Empty : code;
            string good = skipped && errorAt.HasValue ? t.Substring(0, System.Math.Min(System.Math.Max(errorAt.Value, 0), t.Length)) : t;
            long chars = CodeMatcher.StripWs(good).Length;
            long lines = skipped ? 0 : code.Split('\n').Count(l => !string.IsNullOrWhiteSpace(l));
            long own = System.Math.Max(0, chars - accepted);
            return new StepCredit(own, own == chars ? lines : lines * own / chars);
        }
    }
}
