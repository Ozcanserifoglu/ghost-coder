using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Models;
using GhostCoder.Core.Security;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Stats
{
    /// <summary>A line of a plan the user mistyped.</summary>
    public sealed class MistypedLine
    {
        public MistypedLine(string file, string line, long count, long at = 0)
        {
            File = file;
            Line = line;
            Count = count;
            At = at;
        }

        public string File { get; }
        public string Line { get; }
        public long Count { get; set; }
        /// <summary>Unix milliseconds of the last mistake.</summary>
        public long At { get; }
    }

    /// <summary>How one line of a practice went.</summary>
    public sealed class PracticeResult
    {
        public PracticeResult(string file, string line, long mistakes, bool byHand)
        {
            File = file;
            Line = line;
            Mistakes = mistakes;
            ByHand = byHand;
        }

        public string File { get; }
        public string Line { get; }
        public long Mistakes { get; }
        /// <summary>Typed to the end, not skipped and not filled in with Tab.</summary>
        public bool ByHand { get; }
    }

    /// <summary>
    /// The lines the user mistyped (~/.ghost-coder/mistakes.json, shared with the VS Code extension), so they can be
    /// practised again. Only the plan's own line is kept, never what was typed instead, and nothing from files that
    /// usually hold passwords. The file stays on this computer. The same rules as src/mistakes.js, checked by
    /// shared/testcases/mistakes.json: { "version": 1, "lines": [ { file, line, count, at } ] }, newest first.
    /// </summary>
    public static class MistakeStore
    {
        public const int Keep = 200;
        private const int Version = 1;
        private const int MaxLine = 200; // characters: a longer line is no exercise
        private const int MinChars = 3; // without whitespace: "}" or ");" is not worth practising
        private const int PerPractice = 10;
        private const int Shown = 3; // lines the panel lists
        private const int ForAgent = 10; // lines ghost_coder_status names
        private static readonly Regex Extension = new Regex(@"[^.](\.[A-Za-z0-9]{1,10})$", RegexOptions.CultureInvariant);
        private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

        public static string DefaultPath() => Path.Combine(Path.GetDirectoryName(StatsFile.DefaultPath())!, "mistakes.json");

        private static string BaseName(string file) => file.Substring(file.LastIndexOfAny(new[] { '/', '\\' }) + 1);

        /// <summary>".js" of "src/app.js", or "" (also for ".env": that is a name, not an extension).</summary>
        private static string ExtOf(string file)
        {
            var m = Extension.Match(BaseName(file));
            return m.Success ? m.Groups[1].Value.ToLowerInvariant() : string.Empty;
        }

        private static bool Keepable(string file, string line) =>
            CodeMatcher.StripWs(line).Length >= MinChars && line.Length <= MaxLine && !SecretFiles.IsSecret(file);

        private static bool SameLine(string fileA, string lineA, string fileB, string lineB) => lineA == lineB && ExtOf(fileA) == ExtOf(fileB);

        private static List<MistypedLine> WorstFirst(IEnumerable<MistypedLine> lines) => lines.OrderByDescending(l => l.Count).ToList(); // stable

        /// <summary>The file's text; anything unreadable is an empty list (it is not precious).</summary>
        public static List<MistypedLine> Parse(string text)
        {
            JToken? root;
            try
            {
                root = JsonConvert.DeserializeObject<JToken>(text, new JsonSerializerSettings { DateParseHandling = DateParseHandling.None });
            }
            catch (JsonException)
            {
                root = null;
            }
            var lines = new List<MistypedLine>();
            foreach (var l in ((root as JObject)?["lines"] as JArray ?? new JArray()).OfType<JObject>())
            {
                if (l["file"]?.Type != JTokenType.String || l["line"]?.Type != JTokenType.String) continue;
                string file = (string)l["file"]!, line = (string)l["line"]!;
                long count = Whole(l["count"]);
                if (Keepable(file, line) && count > 0) lines.Add(new MistypedLine(file, line, count, Math.Max(0, Whole(l["at"]))));
            }
            return lines;
        }

        private static long Whole(JToken? t) => t is JValue v && v.Type == JTokenType.Integer && v.Value is long n ? n : 0;

        /// <summary>Adds a session's mistyped lines on top; a line already there counts on.</summary>
        public static List<MistypedLine> Add(List<MistypedLine> lines, IEnumerable<MistypedLine> found, long at)
        {
            var fresh = new List<MistypedLine>();
            foreach (var f in found)
            {
                if (!Keepable(f.File, f.Line)) continue;
                var again = fresh.Find(l => SameLine(l.File, l.Line, f.File, f.Line));
                if (again != null)
                {
                    again.Count += f.Count;
                    continue;
                }
                var old = lines.Find(l => SameLine(l.File, l.Line, f.File, f.Line));
                fresh.Add(new MistypedLine(f.File, f.Line, f.Count + (old?.Count ?? 0), at));
            }
            return fresh.Concat(lines.Where(l => !fresh.Exists(f => SameLine(f.File, f.Line, l.File, l.Line)))).Take(Keep).ToList();
        }

        /// <summary>What to practise: the worst lines of the language with the most mistakes, as a plan for one empty file. Null: nothing.</summary>
        public static Plan? PracticePlan(List<MistypedLine> lines)
        {
            // GroupBy keeps the order of first appearance and OrderByDescending is stable: the first of equals, as in JS.
            var worst = lines.GroupBy(l => ExtOf(l.File)).OrderByDescending(g => g.Sum(l => l.Count)).FirstOrDefault();
            if (worst == null) return null;
            string file = "practice" + (worst.Key.Length > 0 ? worst.Key : ".txt");
            return new Plan
            {
                Summary = "The lines you mistyped, once more.",
                Steps = WorstFirst(worst).Take(PerPractice).Select(l => new PlanStep
                {
                    Kind = StepKind.Type,
                    File = file,
                    Title = $"A line from {BaseName(l.File)}",
                    Explanation = $"Mistakes so far: {l.Count}. Type it without one and it leaves the list.",
                    Code = l.Line
                }).ToList()
            };
        }

        /// <summary>After a practice: a line typed by hand without a mistake leaves the list, a mistyped one counts on.</summary>
        public static List<MistypedLine> Settle(List<MistypedLine> lines, IEnumerable<PracticeResult> results, long at)
        {
            var left = lines;
            var again = new List<PracticeResult>();
            foreach (var r in results)
            {
                if (r.Mistakes > 0) again.Add(r);
                else if (r.ByHand) left = left.Where(l => !SameLine(l.File, l.Line, r.File, r.Line)).ToList();
            }
            // The practice file's name must not replace the name of the file the line came from.
            return Add(left, again.Select(r => new MistypedLine(left.Find(l => SameLine(l.File, l.Line, r.File, r.Line))?.File ?? r.File, r.Line, r.Mistakes)).ToList(), at);
        }

        /// <summary>The panel's "mistakes" message (shared/panel/PROTOCOL.md).</summary>
        public static JObject Message(List<MistypedLine> lines) => new JObject
        {
            ["type"] = "mistakes",
            ["total"] = lines.Count,
            ["lines"] = new JArray(WorstFirst(lines).Take(Shown).Select(l => new JObject { ["line"] = l.Line, ["file"] = BaseName(l.File), ["count"] = l.Count }))
        };

        /// <summary>What ghost_coder_status tells the agent about a session's mistyped lines: they come from the agent's own plan.</summary>
        public static JArray Struggled(IEnumerable<MistypedLine> found) =>
            new JArray(WorstFirst(found.Where(f => Keepable(f.File, f.Line))).Take(ForAgent)
                .Select(f => new JObject { ["file"] = f.File, ["line"] = f.Line, ["mistakes"] = f.Count }));

        public static List<MistypedLine> Load(string? file = null)
        {
            string path = file ?? DefaultPath();
            return File.Exists(path) ? Parse(File.ReadAllText(path, Encoding.UTF8)) : new List<MistypedLine>();
        }

        /// <summary>Changes the list under the shared lock: <paramref name="change"/> returns the new one.</summary>
        public static async Task UpdateAsync(Func<List<MistypedLine>, List<MistypedLine>> change, string? file = null)
        {
            string path = file ?? DefaultPath();
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            using (await StatsFile.AcquireLockAsync(path + ".lock").ConfigureAwait(false))
            {
                var data = new JObject
                {
                    ["version"] = Version,
                    ["lines"] = new JArray(change(Load(path)).Select(l => new JObject { ["file"] = l.File, ["line"] = l.Line, ["count"] = l.Count, ["at"] = l.At }))
                };
                string tmp = $"{path}.{Guid.NewGuid():N}.tmp";
                File.WriteAllText(tmp, data.ToString(Formatting.Indented), Utf8NoBom);
                await StatsFile.ReplaceAsync(tmp, path).ConfigureAwait(false);
            }
        }
    }
}
