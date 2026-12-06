using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Stats
{
    public sealed class DayRecord
    {
        public long Sessions { get; set; }
        public long Finished { get; set; }
        public long Stopped { get; set; }
        public long Steps { get; set; }
        public long SkippedSteps { get; set; }
        public long Chars { get; set; }
        public long Lines { get; set; }
        public long Mistakes { get; set; }
        public long ActiveSeconds { get; set; }
        public SortedDictionary<string, long> Agents { get; } = new SortedDictionary<string, long>(StringComparer.Ordinal);

        public JObject ToJson()
        {
            var agents = new JObject();
            foreach (var a in Agents) agents[a.Key] = a.Value;
            return new JObject
            {
                ["sessions"] = Sessions, ["finished"] = Finished, ["stopped"] = Stopped, ["steps"] = Steps,
                ["skippedSteps"] = SkippedSteps, ["chars"] = Chars, ["lines"] = Lines, ["mistakes"] = Mistakes,
                ["activeSeconds"] = ActiveSeconds, ["agents"] = agents
            };
        }

        internal void Add(DayRecord r)
        {
            Sessions += r.Sessions; Finished += r.Finished; Stopped += r.Stopped; Steps += r.Steps;
            SkippedSteps += r.SkippedSteps; Chars += r.Chars; Lines += r.Lines; Mistakes += r.Mistakes;
            ActiveSeconds += r.ActiveSeconds;
            foreach (var a in r.Agents) Agents[a.Key] = (Agents.TryGetValue(a.Key, out long n) ? n : 0) + a.Value;
        }
    }

    /// <summary>Sums over several days, with accuracy = chars / (chars + mistakes) in % (null if nothing typed).</summary>
    public sealed class StatsTotals
    {
        public DayRecord Sum { get; } = new DayRecord();
        public int? Accuracy { get; set; }
    }

    public sealed class StatsData
    {
        public SortedDictionary<string, DayRecord> Days { get; } = new SortedDictionary<string, DayRecord>(StringComparer.Ordinal);
    }

    public sealed class StatsFileException : Exception
    {
        public StatsFileException(string message, bool newerVersion) : base(message) => NewerVersion = newerVersion;

        /// <summary>true: written by a newer version (leave it alone); false: unreadable.</summary>
        public bool NewerVersion { get; }
    }

    /// <summary>
    /// Daily records in stats.json. Port of the day functions in src/stats.js;
    /// shared/testcases/stats.json keeps the two identical. Days are "yyyy-MM-dd" in local time.
    /// </summary>
    public static class StatsStore
    {
        public const int Version = 1;
        public const int KeepDays = 400;

        // [0-9] and \z: .NET's \d matches any Unicode digit and $ also matches before a final newline.
        private static readonly Regex DayPattern = new Regex(@"^[0-9]{4}-[0-9]{2}-[0-9]{2}\z");

        public static string LocalDay(DateTime local) => local.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        /// <summary>The day <paramref name="n"/> days after <paramref name="day"/> (negative: before).</summary>
        public static string AddDays(string day, int n) =>
            DateTime.ParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture).AddDays(n).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        /// <summary>Reads the file's text; throws <see cref="StatsFileException"/> on anything that would lose data if overwritten.</summary>
        public static StatsData Parse(string text)
        {
            JObject raw;
            try
            {
                raw = JToken.Parse(text) as JObject ?? throw new StatsFileException("The stats file is not valid.", false);
            }
            catch (JsonException)
            {
                throw new StatsFileException("The stats file is not valid.", false);
            }

            var version = raw["version"];
            if (version != null && (version.Type == JTokenType.Integer || version.Type == JTokenType.Float) && (double)version > Version)
            {
                throw new StatsFileException("The stats file was written by a newer version of Ghost Coder.", true);
            }

            var data = new StatsData();
            if (raw["days"] is JObject days)
            {
                foreach (var p in days.Properties())
                {
                    if (DayPattern.IsMatch(p.Name)) data.Days[p.Name] = CleanDay(p.Value as JObject);
                }
            }
            return data;
        }

        public static JObject ToJson(StatsData data)
        {
            var days = new JObject();
            foreach (var d in data.Days) days[d.Key] = d.Value.ToJson();
            return new JObject { ["version"] = Version, ["days"] = days };
        }

        public static StatsData AddSession(StatsData data, string day, SessionSummary s)
        {
            if (!data.Days.TryGetValue(day, out var rec)) data.Days[day] = rec = new DayRecord();
            rec.Sessions++;
            if (s.Outcome == "finished") rec.Finished++;
            else rec.Stopped++;
            rec.Steps += s.Steps;
            rec.SkippedSteps += s.SkippedSteps;
            rec.Chars += s.Chars;
            rec.Lines += s.Lines;
            rec.Mistakes += s.Mistakes;
            rec.ActiveSeconds += s.ActiveSeconds;
            rec.Agents[s.Agent] = (rec.Agents.TryGetValue(s.Agent, out long n) ? n : 0) + 1;
            return data;
        }

        /// <summary>Drops days before the last <paramref name="keepDays"/> days (today included). Days after today are kept.</summary>
        public static StatsData Prune(StatsData data, string today, int keepDays = KeepDays)
        {
            string first = AddDays(today, -(keepDays - 1));
            var old = new List<string>();
            foreach (string day in data.Days.Keys)
            {
                if (string.CompareOrdinal(day, first) < 0) old.Add(day);
            }
            foreach (string day in old) data.Days.Remove(day);
            return data;
        }

        /// <summary>Consecutive days with typed code, ending today (or yesterday, while today has nothing yet).</summary>
        public static int Streak(StatsData data, string today)
        {
            bool Active(string d) => data.Days.TryGetValue(d, out var r) && r.Chars > 0;
            string day = Active(today) ? today : AddDays(today, -1);
            int n = 0;
            while (Active(day))
            {
                n++;
                day = AddDays(day, -1);
            }
            return n;
        }

        /// <summary>Sums of the last <paramref name="span"/> days, today included.</summary>
        public static StatsTotals Totals(StatsData data, string today, int span)
        {
            var t = new StatsTotals();
            for (int i = 0; i < span; i++)
            {
                if (data.Days.TryGetValue(AddDays(today, -i), out var rec)) t.Sum.Add(rec);
            }
            long all = t.Sum.Chars + t.Sum.Mistakes;
            t.Accuracy = all == 0 ? (int?)null : (int)Math.Floor(t.Sum.Chars * 100.0 / all + 0.5);
            return t;
        }

        /// <summary>The panel's "stats" message (shared/panel/PROTOCOL.md): today, the last 7 days, daily series and the streak.</summary>
        public static JObject PanelMessage(StatsData data, string today)
        {
            JObject Part(int span)
            {
                var t = Totals(data, today, span);
                var json = t.Sum.ToJson();
                json["accuracy"] = t.Accuracy.HasValue ? t.Accuracy.Value : JValue.CreateNull();
                return json;
            }

            var daily = new JArray();
            for (int i = 6; i >= 0; i--)
            {
                string day = AddDays(today, -i);
                data.Days.TryGetValue(day, out var rec);
                long chars = rec?.Chars ?? 0;
                long mistakes = rec?.Mistakes ?? 0;
                long all = chars + mistakes;
                daily.Add(new JObject
                {
                    ["day"] = day,
                    ["chars"] = chars,
                    ["accuracy"] = all == 0 ? JValue.CreateNull() : (JToken)(int)Math.Floor(chars * 100.0 / all + 0.5),
                });
            }

            return new JObject { ["type"] = "stats", ["today"] = Part(1), ["week"] = Part(7), ["daily"] = daily, ["streak"] = Streak(data, today) };
        }

        private static long Count(JToken? t)
        {
            if (t == null || (t.Type != JTokenType.Integer && t.Type != JTokenType.Float)) return 0;
            double d = (double)t;
            return d > 0 && !double.IsInfinity(d) ? (long)Math.Floor(Math.Min(d, long.MaxValue)) : 0;
        }

        private static DayRecord CleanDay(JObject? raw)
        {
            var day = new DayRecord();
            if (raw == null) return day;
            day.Sessions = Count(raw["sessions"]);
            day.Finished = Count(raw["finished"]);
            day.Stopped = Count(raw["stopped"]);
            day.Steps = Count(raw["steps"]);
            day.SkippedSteps = Count(raw["skippedSteps"]);
            day.Chars = Count(raw["chars"]);
            day.Lines = Count(raw["lines"]);
            day.Mistakes = Count(raw["mistakes"]);
            day.ActiveSeconds = Count(raw["activeSeconds"]);
            if (raw["agents"] is JObject agents)
            {
                foreach (var a in agents.Properties())
                {
                    long n = Count(a.Value);
                    if (n > 0) day.Agents[a.Name] = n;
                }
            }
            return day;
        }
    }
}
