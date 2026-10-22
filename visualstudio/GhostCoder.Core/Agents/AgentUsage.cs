using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Agents
{
    /// <summary>
    /// Plan limits of the connected coding agents: the panel's "usage" message (shared/panel/PROTOCOL.md). The same
    /// rules as the VS Code extension's src/usage.js, checked by shared/testcases/usage.json.
    /// Claude Code: the text of `claude -p /usage` (a slash command: no model call, no tokens; takes a few seconds).
    /// Codex: the last rate_limits event in its newest session log (~/.codex/sessions/YYYY/MM/DD/*.jsonl).
    /// Antigravity CLI and Antigravity: `agy -p /usage --output-format json` (also a slash command without a model call);
    /// one Google account, so it runs once for both. Its limits are per model group.
    /// Gemini CLI: nothing readable, shown as unavailable.
    /// </summary>
    public static class AgentUsage
    {
        public static readonly IReadOnlyList<string> ClaudeArgs = new[] { "-p", "/usage", "--output-format", "text", "--no-session-persistence" };
        public static readonly IReadOnlyList<string> AgyArgs = new[] { "-p", "/usage", "--output-format", "json" };
        private const int CodexTailBytes = 512 * 1024; // rate limits come with every turn: the end of the log is enough
        private const int CodexRecentDays = 3; // day folders to look through for the newest log

        private static readonly Regex ClaudeSession = new Regex(
            @"^Current session:\s*(\d+(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+?))?\s*$", RegexOptions.Multiline);
        private static readonly Regex ClaudeWeek = new Regex(
            @"^Current week \(all models\):\s*(\d+(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+?))?\s*$", RegexOptions.Multiline);
        private static readonly Regex TimeZoneSuffix = new Regex(@"\s*\([^)]*\)\s*$");

        /// <summary>`claude -p /usage` text -> { session, week } (each { used, resets } or null), or null when it shows no limits.</summary>
        public static JObject? ParseClaude(string text)
        {
            text = text.Replace("\r\n", "\n");
            JObject? Line(Regex re)
            {
                var m = re.Match(text);
                if (!m.Success) return null;
                string? resets = m.Groups[2].Success ? TimeZoneSuffix.Replace(m.Groups[2].Value, string.Empty).Trim() : null;
                return new JObject
                {
                    ["used"] = Percent(double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture)),
                    ["resets"] = string.IsNullOrEmpty(resets) ? JValue.CreateNull() : new JValue(resets),
                };
            }
            var session = Line(ClaudeSession);
            var week = Line(ClaudeWeek);
            return session == null && week == null ? null : new JObject { ["session"] = session, ["week"] = week };
        }

        /// <summary>
        /// Lines of a Codex session log -> { session, week } (each { used, resetsAt } or null), or null without limits.
        /// Windows up to a day long are the session window, longer ones the week; a window past its reset time is empty.
        /// </summary>
        public static JObject? ParseCodex(IEnumerable<string> lines, double nowSeconds)
        {
            JObject? limits = null;
            foreach (string line in lines)
            {
                if (line.IndexOf("\"rate_limits\"", StringComparison.Ordinal) < 0) continue;
                try
                {
                    var rl = JObject.Parse(line)["payload"]?["rate_limits"] as JObject;
                    if (rl != null && (rl["primary"] is JObject || rl["secondary"] is JObject)) limits = rl;
                }
                catch (JsonException)
                {
                    // A half-written or foreign line.
                }
            }
            if (limits == null) return null;

            JObject? session = null, week = null;
            foreach (var w in new[] { limits["primary"] as JObject, limits["secondary"] as JObject })
            {
                if (w?["used_percent"] is not JValue usedValue || (usedValue.Type != JTokenType.Integer && usedValue.Type != JTokenType.Float)) continue;
                double? resetsAt = w["resets_at"] is JValue r && (r.Type == JTokenType.Integer || r.Type == JTokenType.Float) ? r.Value<double>() : (double?)null;
                bool passed = resetsAt.HasValue && resetsAt.Value <= nowSeconds;
                var value = passed
                    ? new JObject { ["used"] = 0, ["resetsAt"] = null }
                    : new JObject
                    {
                        ["used"] = Percent(usedValue.Value<double>()),
                        ["resetsAt"] = resetsAt.HasValue ? Number(resetsAt.Value * 1000) : null,
                    };
                double minutes = w["window_minutes"] is JValue wm && (wm.Type == JTokenType.Integer || wm.Type == JTokenType.Float) ? wm.Value<double>() : 0;
                if (minutes > 24 * 60) week = value;
                else session = value;
            }
            return session == null && week == null ? null : new JObject { ["session"] = session, ["week"] = week };
        }

        /// <summary>
        /// `agy -p /usage --output-format json` output -> { session: null, week: null, groups: [{ name, session, week }] }
        /// (each window { used, resetsAt } or null), or null without limits. A "weekly" bucket is the week, any other the
        /// session; a window past its reset time is empty.
        /// </summary>
        public static JObject? ParseAgy(string text, double nowMs)
        {
            JObject? data = null;
            foreach (string line in text.Split('\n'))
            {
                if (!line.Trim().StartsWith("{", StringComparison.Ordinal)) continue;
                try
                {
                    // Dates stay text, read below like JavaScript's Date.parse.
                    using var reader = new JsonTextReader(new StringReader(line)) { DateParseHandling = DateParseHandling.None };
                    var command = JObject.Load(reader)["command"] as JObject;
                    if (command?["name"]?.Type == JTokenType.String && (string)command["name"]! == "usage" && command["data"] is JObject d) data = d;
                }
                catch (JsonException)
                {
                    // A log line, not the result.
                }
            }
            var groups = new JArray();
            foreach (var g in (data?["groups"] as JArray)?.OfType<JObject>() ?? Enumerable.Empty<JObject>())
            {
                var group = new JObject
                {
                    ["name"] = g["name"]?.Type == JTokenType.String ? (string)g["name"]! : string.Empty,
                    ["session"] = null,
                    ["week"] = null,
                };
                foreach (var b in (g["buckets"] as JArray)?.OfType<JObject>() ?? Enumerable.Empty<JObject>())
                {
                    if (!(b["remaining_fraction"] is JValue rf) || (rf.Type != JTokenType.Integer && rf.Type != JTokenType.Float)) continue;
                    double? resetsAt = null;
                    if (b["reset_time"]?.Type == JTokenType.String && DateTimeOffset.TryParse((string)b["reset_time"]!,
                        CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var reset))
                    {
                        resetsAt = reset.ToUnixTimeMilliseconds();
                    }
                    bool passed = resetsAt.HasValue && resetsAt.Value <= nowMs;
                    double used = Math.Round((1 - Math.Min(1, Math.Max(0, rf.Value<double>()))) * 1000, MidpointRounding.AwayFromZero) / 10;
                    group[(string?)b["window"] == "weekly" ? "week" : "session"] = passed
                        ? new JObject { ["used"] = 0, ["resetsAt"] = null }
                        : new JObject { ["used"] = Number(used), ["resetsAt"] = resetsAt.HasValue ? Number(resetsAt.Value) : null };
                }
                if (group["session"]!.Type != JTokenType.Null || group["week"]!.Type != JTokenType.Null) groups.Add(group);
            }
            return groups.Count == 0 ? null : new JObject { ["session"] = null, ["week"] = null, ["groups"] = groups };
        }

        /// <summary>The most recently written Codex session log, or null.</summary>
        public static string? NewestCodexLog(string userHome)
        {
            string root = Path.Combine(userHome, ".codex", "sessions");
            IEnumerable<string> Subdirs(string dir)
            {
                try
                {
                    return Directory.GetDirectories(dir).OrderByDescending(d => Path.GetFileName(d), StringComparer.Ordinal).ToList();
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    return Array.Empty<string>();
                }
            }
            var days = Subdirs(root).SelectMany(Subdirs).SelectMany(Subdirs).Take(CodexRecentDays);
            string? best = null;
            DateTime bestTime = DateTime.MinValue;
            foreach (string dir in days)
            {
                string[] files;
                try { files = Directory.GetFiles(dir, "*.jsonl"); }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException) { continue; }
                foreach (string f in files)
                {
                    DateTime t = File.GetLastWriteTimeUtc(f);
                    if (best == null || t > bestTime)
                    {
                        best = f;
                        bestTime = t;
                    }
                }
            }
            return best;
        }

        private static List<string> ReadTailLines(string file, int bytes)
        {
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            long start = Math.Max(0, stream.Length - bytes);
            stream.Seek(start, SeekOrigin.Begin);
            using var reader = new StreamReader(stream, new UTF8Encoding(false));
            var lines = reader.ReadToEnd().Split('\n').ToList();
            if (start > 0 && lines.Count > 0) lines.RemoveAt(0); // cut in the middle
            return lines;
        }

        /// <summary>One agent's entry of the usage message.</summary>
        public static JObject ForAgent(AgentStatus agent, IAgentCli cli, string userHome, DateTimeOffset now) =>
            ForAgent(agent, cli, userHome, now, new Dictionary<string, CliResult>());

        // runs: the CLI results of this message, so a command asked for two agents runs once.
        private static JObject ForAgent(AgentStatus agent, IAgentCli cli, string userHome, DateTimeOffset now, Dictionary<string, CliResult> runs)
        {
            var entry = new JObject { ["id"] = agent.Id, ["name"] = agent.Name };
            try
            {
                JObject? usage = null;
                if (agent.Id == "claude")
                {
                    string? claude = cli.Find("claude");
                    if (claude == null)
                    {
                        entry["error"] = "The claude command was not found.";
                        return entry;
                    }
                    var result = cli.Run(claude, ClaudeArgs);
                    usage = result.ExitCode == 0 ? ParseClaude(result.Output) : null;
                }
                else if (agent.Id == "agy" || agent.Id == "antigravity")
                {
                    string? agy = cli.Find("agy");
                    if (agy != null) // the IDE alone has no command to ask
                    {
                        if (!runs.TryGetValue(agy, out var result)) runs[agy] = result = cli.Run(agy, AgyArgs);
                        usage = result.ExitCode == 0 ? ParseAgy(result.Output, now.ToUnixTimeMilliseconds()) : null;
                    }
                }
                else if (agent.Id == "codex")
                {
                    string? log = NewestCodexLog(userHome);
                    usage = log == null ? null : ParseCodex(ReadTailLines(log, CodexTailBytes), now.ToUnixTimeMilliseconds() / 1000.0);
                }
                if (usage == null) entry["unavailable"] = true;
                else entry.Merge(usage);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is AgentConfigException
                || ex is System.ComponentModel.Win32Exception)
            {
                entry["error"] = ex.Message;
            }
            return entry;
        }

        /// <summary>
        /// The usage message for the agents that have a ghost-coder server. <paramref name="first"/>: the running plan's
        /// agent as the bridge named it ("Claude Code", "codex-mcp-client", ...); the agent whose id it contains goes on top.
        /// <paramref name="order"/>: agent ids in the order the user connected them; they follow in that order.
        /// </summary>
        public static JObject Message(IEnumerable<AgentStatus> agents, IAgentCli cli, string userHome, string? first, DateTimeOffset now,
            IReadOnlyList<string>? order = null)
        {
            string top = (first ?? string.Empty).ToLowerInvariant();
            var ranks = (order ?? new string[0]).ToList();
            var runs = new Dictionary<string, CliResult>();
            var list = agents
                .Where(a => a.State == AgentState.Connected || a.State == AgentState.Different)
                .Select(a => ForAgent(a, cli, userHome, now, runs))
                .OrderByDescending(j => top.Length > 0 && top.Contains((string)j["id"]!))
                .ThenBy(j => ranks.Contains((string)j["id"]!) ? ranks.IndexOf((string)j["id"]!) : ranks.Count)
                .ToList();
            return new JObject { ["type"] = "usage", ["agents"] = new JArray(list) };
        }

        private static JToken Percent(double value) => Number(Math.Min(100, Math.Max(0, value)));

        // Whole numbers as integers, like JSON written by hand (and by JavaScript).
        private static JToken Number(double value) =>
            Math.Abs(value - Math.Round(value)) < 1e-9 && Math.Abs(value) < long.MaxValue ? new JValue((long)Math.Round(value)) : new JValue(value);
    }
}
