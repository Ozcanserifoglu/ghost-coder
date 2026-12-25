using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using GhostCoder.Core.Models;
using GhostCoder.Core.Security;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Planning
{
    /// <summary>
    /// A plan as a file (*.ghostplan.json) to give to someone else. It holds the task and the steps, nothing about this
    /// computer: no project path, no agent, no typing results. A plan file comes from anywhere, so it is checked like an
    /// agent's plan before it starts, its files must stay inside the project, and its commands are only ever shown.
    /// The same as src/planfile.js, checked by shared/testcases/planfile.json.
    /// </summary>
    public static class PlanFile
    {
        public const long MaxBytes = 1024 * 1024;
        private const int Format = 1;

        private static bool IsAbsolute(string file) => Regex.IsMatch(file, @"^([a-zA-Z]:|[\\/])");
        private static string Slashes(string file) => file.Replace('\\', '/');
        private static string Str(JToken? t) => t?.Type == JTokenType.String ? (string)t! : string.Empty;

        /// <summary>A step's file relative to the project, or null when it is outside of it.</summary>
        private static string? RelativeFile(string root, string file)
        {
            string rel = Slashes(file);
            if (IsAbsolute(rel))
            {
                string b = Slashes(root).TrimEnd('/');
                var how = Regex.IsMatch(b, "^[a-zA-Z]:") ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
                if (b.Length == 0 || !rel.StartsWith(b + "/", how)) return null;
                rel = rel.Substring(b.Length + 1);
            }
            return rel.Length == 0 || rel.Split('/').Contains("..") ? null : rel;
        }

        /// <summary>A recent plan (HistoryStore) -> the object that goes into the file.</summary>
        public static JObject Export(JObject entry)
        {
            var steps = new JArray();
            foreach (var s in ((JArray)entry["steps"]!).OfType<JObject>())
            {
                string kind = Str(s["kind"]);
                var step = new JObject { ["kind"] = kind };
                if (kind != "run")
                {
                    step["file"] = RelativeFile(Str(entry["root"]), Str(s["file"]))
                        ?? throw new InvalidOperationException($"Step {steps.Count + 1} uses a file outside the project, so this plan can't be shared.");
                }
                step["title"] = Str(s["title"]);
                foreach (string field in new[] { "explanation", "anchor", "code" })
                {
                    if (Str(s[field]).Length > 0) step[field] = Str(s[field]);
                }
                steps.Add(step);
            }
            return new JObject { ["ghostCoderPlan"] = Format, ["task"] = Str(entry["task"]), ["summary"] = Str(entry["summary"]), ["steps"] = steps };
        }

        /// <summary>The file's text -> the plan; throws <see cref="InvalidOperationException"/> with a message for the user.</summary>
        public static Plan Parse(string text)
        {
            JObject? raw = null;
            try
            {
                raw = JsonConvert.DeserializeObject<JToken>(text.TrimStart('\uFEFF'), new JsonSerializerSettings { DateParseHandling = DateParseHandling.None }) as JObject;
            }
            catch (JsonException)
            {
                // Below.
            }
            long version = raw?["ghostCoderPlan"] is JValue v && v.Value is long n ? n : 0;
            if (raw == null || version < 1) throw new InvalidOperationException("This is not a Ghost Coder plan file.");
            if (version > Format) throw new InvalidOperationException("This plan file was made by a newer version of Ghost Coder.");
            var plan = PlanNormalizer.Normalize(new JObject { ["task"] = Str(raw["task"]), ["summary"] = raw["summary"], ["steps"] = raw["steps"] });
            for (int i = 0; i < plan.Steps.Count; i++)
            {
                var s = plan.Steps[i];
                if (s.Kind == StepKind.Run) continue;
                if (string.IsNullOrEmpty(s.File)) throw new InvalidOperationException($"Step {i + 1} has no file.");
                if (IsAbsolute(s.File!) || RelativeFile(string.Empty, s.File!) == null) throw new InvalidOperationException($"Step {i + 1} has a file outside the project: {s.File}");
            }
            return plan;
        }

        /// <summary>"Sort the scores" -> "sort-the-scores.ghostplan.json".</summary>
        public static string FileName(string task, string summary)
        {
            string name = (task.Length > 0 ? task : summary).Normalize(NormalizationForm.FormD);
            name = Regex.Replace(name, "[\u0300-\u036f]", string.Empty).Replace('\u0131', 'i').ToLowerInvariant();
            name = Regex.Replace(name, "[^a-z0-9]+", "-");
            name = name.Substring(0, Math.Min(40, name.Length)).Trim('-');
            return (name.Length > 0 ? name : "plan") + ".ghostplan.json";
        }

        /// <summary>What to tell the user before a shared plan starts: its files, and the commands it will ask them to run.</summary>
        public static string Describe(IReadOnlyList<PlanStep> steps)
        {
            string Cut(List<string> list) => string.Join("\n", list.Count > 10 ? list.Take(10).Concat(new[] { $"... and {list.Count - 10} more" }) : list);
            var files = steps.Where(s => !string.IsNullOrEmpty(s.File)).Select(s => Slashes(s.File!)).Distinct().ToList();
            var commands = steps.Where(s => s.Kind == StepKind.Run).Select(s => s.Code).ToList();
            return $"{steps.Count} step{(steps.Count == 1 ? "" : "s")}"
                + (files.Count > 0 ? $"\n\nFiles:\n{Cut(files)}" : string.Empty)
                + (commands.Count > 0 ? $"\n\nIt asks you to run these commands. Check them first:\n{Cut(commands)}" : string.Empty);
        }

        /// <summary>The files of a stored plan's steps whose content should not be given away without a second look.</summary>
        public static List<string> SecretFilesOf(IEnumerable<JToken> steps) =>
            steps.Where(s => Str(s["code"]).Length > 0 && Str(s["file"]).Length > 0 && SecretFiles.IsSecret(Str(s["file"])))
                .Select(s => Str(s["file"])).Distinct().ToList();
    }
}
