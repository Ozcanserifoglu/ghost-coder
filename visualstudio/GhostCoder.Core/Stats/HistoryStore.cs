using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using GhostCoder.Core.Models;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Stats
{
    /// <summary>
    /// Recent plans: ~/.ghost-coder/history.json, shared with the VS Code extension (src/history.js), written under the
    /// same kind of lock as stats.json. Every session that ended, newest first, so the panel can list them and start
    /// one again to practise it. The same rules in both editors (shared/testcases/history.json).
    /// { "version": 1, "plans": [ { id, at, root, task, summary, agent, outcome, done, runs, steps: [plan steps] } ] }
    /// `runs` = how many times the plan was typed to the end (a plan started again keeps its id and counts on): recall mode.
    /// </summary>
    /// <summary>Compact result summary of a finished run, stored on a history entry for Recall comparison.</summary>
    public sealed class RunMetrics
    {
        public int Secs { get; set; }
        public int Errors { get; set; }
        public int Wpm { get; set; }

        public JObject ToJson() => new JObject
        {
            ["secs"] = Secs,
            ["errors"] = Errors,
            ["wpm"] = Wpm,
        };
    }

    public static class HistoryStore
    {
        public const int Keep = 30;
        private const int Version = 1;
        private const int MaxPlanChars = 200 * 1000; // a plan bigger than this is not kept (it would bloat the file)
        private static readonly string[] Kinds = { "type", "delete_code", "create_file", "delete_file", "run" };
        private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

        public static string DefaultPath()
        {
            string home = Environment.GetEnvironmentVariable("GHOST_CODER_HOME")
                ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ghost-coder");
            return Path.Combine(home, "history.json");
        }

        public static string NewId() => Guid.NewGuid().ToString("N").Substring(0, 16);

        private static string Str(JToken? t) => t?.Type == JTokenType.String ? (string)t! : string.Empty;

        /// <summary>Times the plan was finished: the stored count, or 1 for an older entry that did finish.</summary>
        private static int Runs(JObject p) =>
            p["runs"]?.Type == JTokenType.Integer && p["runs"]!.Value<long>() >= 0
                ? (int)Math.Min(p["runs"]!.Value<long>(), int.MaxValue)
                : Str(p["outcome"]) == "finished" ? 1 : 0;

        /// <summary>
        /// Recall mode: the hint mode for a plan that was already typed <paramref name="runs"/> times. The hints fade with
        /// every run (the whole line, then the next word, then only mistakes), but never get stronger than the chosen mode.
        /// </summary>
        public static GhostMode RecallMode(GhostMode mode, int runs)
        {
            int chosen = mode == GhostMode.Line ? 2 : mode == GhostMode.Word ? 1 : 0;
            int level = runs >= 2 ? 0 : runs == 1 ? 1 : 2;
            int m = Math.Min(chosen, level);
            return m == 2 ? GhostMode.Line : m == 1 ? GhostMode.Word : GhostMode.Off;
        }

        private static bool IsNumber(JToken? t) => t?.Type == JTokenType.Integer || t?.Type == JTokenType.Float;

        /// <summary>Parses an optional stored run result ({ secs, errors, wpm }), or null when absent/invalid.</summary>
        public static RunMetrics? ParseRunMetrics(JToken? raw)
        {
            if (raw is not JObject obj || !IsNumber(obj["secs"]) || !IsNumber(obj["errors"])) return null;
            double secs = obj["secs"]!.Value<double>();
            double errors = obj["errors"]!.Value<double>();
            double wpm = IsNumber(obj["wpm"]) ? obj["wpm"]!.Value<double>() : 0;
            if (double.IsNaN(secs) || double.IsInfinity(secs) || secs < 0) return null;
            if (double.IsNaN(errors) || double.IsInfinity(errors) || errors < 0) return null;
            if (double.IsNaN(wpm) || double.IsInfinity(wpm) || wpm < 0) wpm = 0;
            return new RunMetrics
            {
                Secs = (int)Math.Min(Math.Floor(secs), int.MaxValue),
                Errors = (int)Math.Min(Math.Floor(errors), int.MaxValue),
                Wpm = (int)Math.Min(Math.Floor(wpm), 300),
            };
        }

        /// <summary>A stored plan, or null when it is not one (the file is shared and may be edited by hand).</summary>
        public static JObject? CleanPlan(JToken? raw)
        {
            if (raw is not JObject p || Str(p["id"]).Length == 0 || p["steps"] is not JArray rawSteps) return null;
            var steps = new JArray(rawSteps.OfType<JObject>()
                .Where(s => Kinds.Contains(Str(s["kind"])) && (s["file"]?.Type == JTokenType.String || Str(s["kind"]) == "run"))
                .Select(s => new JObject
                {
                    ["kind"] = Str(s["kind"]), ["file"] = Str(s["kind"]) == "run" ? string.Empty : Str(s["file"]), ["title"] = Str(s["title"]),
                    ["explanation"] = Str(s["explanation"]), ["anchor"] = Str(s["anchor"]), ["code"] = Str(s["code"]),
                }));
            if (steps.Count == 0) return null;
            double done = IsNumber(p["done"]) ? p["done"]!.Value<double>() : 0;
            var clean = new JObject
            {
                ["id"] = Str(p["id"]),
                ["at"] = IsNumber(p["at"]) ? p["at"]!.DeepClone() : 0,
                ["root"] = Str(p["root"]),
                ["task"] = Str(p["task"]),
                ["summary"] = Str(p["summary"]),
                ["agent"] = Str(p["agent"]).Length > 0 ? Str(p["agent"]) : "api",
                ["outcome"] = Str(p["outcome"]) == "finished" ? "finished" : "stopped",
                ["done"] = done > 0 ? Math.Min((long)Math.Floor(done), steps.Count) : 0,
                ["runs"] = Runs(p),
                ["steps"] = steps,
            };
            var lastResult = ParseRunMetrics(p["lastResult"]);
            if (lastResult != null) clean["lastResult"] = lastResult.ToJson();
            return clean;
        }

        /// <summary>The file's text -> { version, plans }; anything unreadable is an empty history (it is not precious).</summary>
        public static JObject Parse(string text)
        {
            JToken? root;
            try
            {
                root = JToken.Parse(text);
            }
            catch (JsonException)
            {
                root = null;
            }
            var plans = (root as JObject)?["plans"] is JArray raw
                ? raw.Select(CleanPlan).Where(p => p != null).Cast<JToken>()
                : Enumerable.Empty<JToken>();
            return new JObject { ["version"] = Version, ["plans"] = new JArray(plans) };
        }

        /// <summary>Adds an ended session's plan on top (replacing one with the same id) and keeps the newest <see cref="Keep"/>.</summary>
        public static JObject AddPlan(JObject data, JToken plan)
        {
            var clean = CleanPlan(plan);
            if (clean == null || clean.ToString(Formatting.None).Length > MaxPlanChars) return data;
            string id = (string)clean["id"]!;
            var others = ((data["plans"] as JArray) ?? new JArray()).Where(p => Str(p["id"]) != id).Select(p => p.DeepClone());
            data["plans"] = new JArray(new JToken[] { clean }.Concat(others).Take(Keep));
            return data;
        }

        /// <summary>
        /// The panel's "history" message. <paramref name="openRoots"/>: this window's folders; a plan whose project is one
        /// of them (or inside one) can be started again here.
        /// </summary>
        public static JObject Message(JObject data, IEnumerable<string> openRoots, bool caseInsensitive = true)
        {
            string Norm(string p)
            {
                string n = p.TrimEnd('\\', '/').Replace('\\', '/');
                return caseInsensitive ? n.ToLowerInvariant() : n;
            }
            var roots = openRoots.Where(r => !string.IsNullOrEmpty(r)).Select(Norm).ToList();
            var plans = ((data["plans"] as JArray) ?? new JArray()).OfType<JObject>().Select(p =>
            {
                string rawRoot = Str(p["root"]);
                string root = Norm(rawRoot);
                string trimmed = rawRoot.TrimEnd('\\', '/');
                return new JObject
                {
                    ["id"] = p["id"]!.DeepClone(), ["at"] = p["at"]!.DeepClone(), ["task"] = p["task"]!.DeepClone(),
                    ["summary"] = p["summary"]!.DeepClone(), ["agent"] = p["agent"]!.DeepClone(), ["outcome"] = p["outcome"]!.DeepClone(),
                    ["steps"] = (p["steps"] as JArray)?.Count ?? 0, ["done"] = p["done"]!.DeepClone(), ["runs"] = Runs(p),
                    ["project"] = trimmed.Length == 0 ? string.Empty : trimmed.Split('\\', '/').Last(),
                    ["here"] = root.Length > 0 && roots.Any(r => root == r || root.StartsWith(r + "/", StringComparison.Ordinal)),
                };
            });
            return new JObject { ["type"] = "history", ["plans"] = new JArray(plans) };
        }

        public static JObject Load(string? file = null)
        {
            string path = file ?? DefaultPath();
            return File.Exists(path) ? Parse(File.ReadAllText(path, Encoding.UTF8)) : Parse("{}");
        }

        /// <summary>The history entry of an ended session (see <see cref="AddPlan"/>).</summary>
        public static JObject Entry(Plan plan, string? root, string agent, string outcome, int done, long at, string? id = null, int priorRuns = 0, RunMetrics? lastResult = null)
        {
            var entry = new JObject
            {
                ["id"] = string.IsNullOrEmpty(id) ? NewId() : id,
                ["at"] = at,
                ["root"] = root ?? string.Empty,
                ["task"] = plan.Task ?? string.Empty,
                ["summary"] = plan.Summary,
                ["agent"] = agent,
                ["outcome"] = outcome,
                ["done"] = done,
                ["runs"] = priorRuns + (outcome == "finished" ? 1 : 0),
                ["steps"] = new JArray(plan.Steps.Select(s => new JObject
                {
                    ["kind"] = s.Kind.ToWire(), ["file"] = s.File ?? string.Empty, ["title"] = s.Title,
                    ["explanation"] = s.Explanation, ["anchor"] = s.Anchor ?? string.Empty, ["code"] = s.Code,
                })),
            };
            if (lastResult != null) entry["lastResult"] = lastResult.ToJson();
            return entry;
        }

        /// <summary>Adds an ended session (see <see cref="AddPlan"/>) to the file under the shared lock.</summary>
        public static async Task<JObject> RecordPlanAsync(JObject plan, string? file = null)
        {
            string path = file ?? DefaultPath();
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            using (await StatsFile.AcquireLockAsync(path + ".lock").ConfigureAwait(false))
            {
                var data = AddPlan(Load(path), plan);
                string tmp = $"{path}.{Guid.NewGuid():N}.tmp";
                File.WriteAllText(tmp, data.ToString(Formatting.Indented), Utf8NoBom);
                await StatsFile.ReplaceAsync(tmp, path).ConfigureAwait(false);
                return data;
            }
        }
    }
}
