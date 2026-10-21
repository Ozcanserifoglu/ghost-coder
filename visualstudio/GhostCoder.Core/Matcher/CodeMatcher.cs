using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using GhostCoder.Core.Models;

namespace GhostCoder.Core.Matcher
{
    public static class CodeMatcher
    {
        private const string OPEN = "([{";
        private const string CLOSE = ")]}";

        public static bool IsWord(char c) =>
            char.IsLetterOrDigit(c) || c == '_' || c == '$';

        public static bool IsWs(char c) =>
            c == ' ' || c == '\t' || c == '\n' || c == '\r';

        public static string StripWs(string s) =>
            Regex.Replace(s, @"\s+", "");

        public static Dictionary<int, int> BracketPairs(string code)
        {
            var pairs = new Dictionary<int, int>();
            var stack = new Stack<int>();
            int n = code.Length;
            int i = 0;

            while (i < n)
            {
                char c = code[i];

                // Single line comment
                if (c == '/' && i + 1 < n && code[i + 1] == '/')
                {
                    while (i < n && code[i] != '\n') i++;
                    continue;
                }

                // Block comment
                if (c == '/' && i + 1 < n && code[i + 1] == '*')
                {
                    int e = code.IndexOf("*/", i + 2, StringComparison.Ordinal);
                    i = e == -1 ? n : e + 2;
                    continue;
                }

                // String literals (including triple quotes and template strings)
                if (c == '"' || c == '\'' || c == '`')
                {
                    string quoteStr = c.ToString();
                    bool triple = i + 2 < n && code[i + 1] == c && code[i + 2] == c;
                    string q = triple ? $"{c}{c}{c}" : quoteStr;
                    i += q.Length;

                    while (i < n)
                    {
                        if (code[i] == '\\')
                        {
                            i += 2;
                            continue;
                        }
                        if (code.Substring(i).StartsWith(q))
                        {
                            i += q.Length;
                            break;
                        }
                        if (!triple && c != '`' && code[i] == '\n') break;
                        i++;
                    }
                    continue;
                }

                int o = OPEN.IndexOf(c);
                if (o != -1)
                {
                    stack.Push(i);
                }
                else
                {
                    int k = CLOSE.IndexOf(c);
                    if (k != -1 && stack.Count > 0 && code[stack.Peek()] == OPEN[k])
                    {
                        pairs[stack.Pop()] = i;
                    }
                }
                i++;
            }

            return pairs;
        }

        public static List<KeyValuePair<int, int>> Enclosing(Dictionary<int, int> pairs, int j)
        {
            var outList = new List<KeyValuePair<int, int>>();
            foreach (var kvp in pairs)
            {
                if (kvp.Key < j && j <= kvp.Value)
                {
                    outList.Add(kvp);
                }
            }
            outList.Sort((a, b) => b.Key.CompareTo(a.Key));
            return outList;
        }

        public static int HolePosition(string typed, int from, int to)
        {
            if (from >= typed.Length) return from;
            int safeTo = Math.Min(to, typed.Length);
            if (from >= safeTo) return from;

            string seg = typed.Substring(from, safeTo - from);
            var m = Regex.Match(seg, @"^[^\n]*\n[ \t]*");
            if (m.Success && seg.Substring(m.Length).Contains("\n"))
            {
                return from + m.Length;
            }
            return from;
        }

        public static int LineIndentAt(string s, int index)
        {
            int i = Math.Min(index, s.Length);
            while (i > 0 && s[i - 1] != '\n' && s[i - 1] != '\r') i--;

            int n = 0;
            while (i < index && i < s.Length)
            {
                if (s[i] == ' ' || s[i] == '\t') n++;
                else break;
                i++;
            }
            return n;
        }

        public static int IndentSign(int prev, int curr)
        {
            if (curr > prev) return 1;
            if (curr < prev) return -1;
            return 0;
        }

        public static MatchResult Match(
            string typed,
            string target,
            Dictionary<int, int>? pairs = null,
            bool indentSensitive = false)
        {
            int i = 0;
            int j = 0;
            var holes = new List<BracketHole>();
            int? prevTIndent = null;
            int? prevYIndent = null;

            MatchResult Fail(int errorAt, int tj, string? reason)
            {
                var h = holes.Count > 0 ? holes[0] : null;
                string? why = reason;
                if (string.IsNullOrEmpty(why) && h != null && errorAt > h.TypedAt)
                {
                    why = "Fill in the brackets first (move the cursor to the ghost text)";
                }

                return new MatchResult
                {
                    Error = true,
                    ErrorAt = errorAt,
                    TargetIndex = h != null ? h.TargetAt : tj,
                    HoleAt = h != null ? h.TypedAt : errorAt,
                    HoleClose = h?.Close,
                    Holes = holes,
                    Done = false,
                    Reason = why
                };
            }

            while (true)
            {
                int ti = i;
                while (ti < typed.Length && IsWs(typed[ti])) ti++;

                int tj = j;
                while (tj < target.Length && IsWs(target[tj])) tj++;

                bool typedWs = ti > i;
                bool targetWs = tj > j;
                bool typedHadNl = typed.Substring(i, ti - i).Contains("\n");
                bool targetHadNl = target.Substring(j, tj - j).Contains("\n");

                if (indentSensitive && ti < typed.Length && tj < target.Length && (targetHadNl || typedHadNl || j == 0))
                {
                    if (j > 0 && targetHadNl && !typedHadNl)
                    {
                        return Fail(ti, tj, "New line needed here (indentation matters in this file)");
                    }
                    if (j > 0 && typedHadNl && !targetHadNl)
                    {
                        return Fail(i, tj, "Unexpected new line");
                    }
                    if (targetHadNl || j == 0)
                    {
                        int tIndent = LineIndentAt(target, tj);
                        int yIndent = LineIndentAt(typed, ti);
                        if (prevTIndent.HasValue && IndentSign(prevTIndent.Value, tIndent) != IndentSign(prevYIndent!.Value, yIndent))
                        {
                            return Fail(ti, tj, "Wrong indentation level");
                        }
                        prevTIndent = tIndent;
                        prevYIndent = yIndent;
                    }
                }

                if (ti >= typed.Length)
                {
                    if (holes.Count > 0)
                    {
                        var h = holes[0];
                        return new MatchResult
                        {
                            Error = false,
                            ErrorAt = typed.Length,
                            TargetIndex = h.TargetAt,
                            HoleAt = h.TypedAt,
                            HoleClose = h.Close,
                            Holes = holes,
                            Done = false,
                            Reason = null
                        };
                    }

                    int nextIdx = indentSensitive ? j : (typedWs ? tj : j);
                    return new MatchResult
                    {
                        Error = false,
                        ErrorAt = typed.Length,
                        TargetIndex = nextIdx,
                        HoleAt = typed.Length,
                        HoleClose = null,
                        Holes = holes,
                        Done = tj >= target.Length,
                        Reason = null
                    };
                }

                if (tj >= target.Length)
                {
                    return Fail(ti, tj, "Nothing more to type in this step");
                }

                char prev = j > 0 ? target[j - 1] : '\0';
                char next = target[tj];

                if (typed[ti] != next && pairs != null)
                {
                    var enclosing = Enclosing(pairs, tj);
                    var hit = enclosing.FirstOrDefault(p => target[p.Value] == typed[ti]);
                    if (hit.Key != 0 || hit.Value != 0)
                    {
                        int hp = HolePosition(typed, i, ti);
                        int ta = j;
                        if (hp > i)
                        {
                            while (ta < hit.Value && IsWs(target[ta])) ta++;
                        }
                        holes.Add(new BracketHole(hp, ta, hit.Value));
                        i = ti + 1;
                        j = hit.Value + 1;
                        continue;
                    }
                }

                if (targetWs && !typedWs && IsWord(prev) && IsWord(next))
                {
                    return Fail(ti, tj, "A space is needed here");
                }

                if (typedWs && !targetWs && IsWord(prev) && IsWord(next) && j > 0)
                {
                    return Fail(i, tj, "No space here");
                }

                if (typed[ti] != next)
                {
                    return Fail(ti, tj, null);
                }

                i = ti + 1;
                j = tj + 1;
            }
        }

        public static string GhostPreview(
            string target,
            int k,
            bool typedEndsWithWsOrEmpty,
            GhostMode mode = GhostMode.Line,
            int maxLen = 120,
            bool indentSensitive = false,
            bool nested = false,
            Dictionary<int, int>? pairs = null,
            int? limit = null)
        {
            if (mode == GhostMode.Off) return string.Empty;

            int lim = limit ?? target.Length;
            if (k >= lim) return string.Empty;

            string rest = target.Substring(k, lim - k);
            if (string.IsNullOrWhiteSpace(rest)) return string.Empty;

            int nl = rest.IndexOf('\n');
            string lineRest = nl == -1 ? rest : rest.Substring(0, nl);

            int start;
            string prefix = "";

            if (!string.IsNullOrWhiteSpace(lineRest))
            {
                var matchWs = Regex.Match(lineRest, @"^\s*");
                int lead = matchWs.Length;
                if (indentSensitive)
                {
                    start = k;
                    if (lead > 0 && !typedEndsWithWsOrEmpty && !char.IsWhiteSpace(lineRest[0]))
                    {
                        prefix = " ";
                    }
                }
                else
                {
                    start = k + lead;
                    if (lead > 0 && !typedEndsWithWsOrEmpty)
                    {
                        prefix = " ";
                    }
                }
            }
            else
            {
                start = k + nl + 1;
                if (!indentSensitive)
                {
                    while (start < lim && IsWs(target[start])) start++;
                }
                prefix = indentSensitive ? "⏎" : "⏎ ";
            }

            string text = "";
            int idx = start;
            while (idx < lim && target[idx] != '\n')
            {
                if (nested && pairs != null && pairs.TryGetValue(idx, out int closeIdx) && closeIdx < lim)
                {
                    text += target[idx].ToString() + target[closeIdx].ToString();
                    idx = closeIdx + 1;
                    if (mode == GhostMode.Word) break;
                    continue;
                }
                text += target[idx];
                idx++;
            }

            text = Regex.Replace(text, @"\s+$", "");

            if (mode == GhostMode.Word)
            {
                var m = Regex.Match(text, indentSensitive
                    ? @"^([ \t]+|[A-Za-z0-9_$]+|[([{][)\]}]|\S)"
                    : @"^([A-Za-z0-9_$]+|[([{][)\]}]|\S)");
                if (m.Success)
                {
                    text = m.Value;
                }
            }

            text = text.Replace("\t", "  ");
            if (text.Length > maxLen)
            {
                text = text.Substring(0, maxLen) + "…";
            }

            if (prefix == "⏎" && !string.IsNullOrEmpty(text) && !char.IsWhiteSpace(text[0]))
            {
                prefix = "⏎ ";
            }

            return prefix + text;
        }

        public static TextRegion AdjustRegion(TextRegion region, int a, int b, int len)
        {
            int start = region.Start;
            int end = region.End;
            int delta = len - (b - a);

            if (b <= start && a < start)
            {
                return new TextRegion(start + delta, end + delta);
            }
            if (a > end)
            {
                return new TextRegion(start, end);
            }

            int newStart = Math.Min(start, a);
            int newEnd = end <= b ? a + len : end + delta;
            return new TextRegion(newStart, Math.Max(newStart, newEnd));
        }

        public static LooseMatch? FindLoose(string hay, string needle, int near = 0)
        {
            string n = StripWs(needle);
            if (string.IsNullOrEmpty(n)) return null;

            var chars = new List<char>();
            var idx = new List<int>();

            for (int i = 0; i < hay.Length; i++)
            {
                if (!IsWs(hay[i]))
                {
                    chars.Add(hay[i]);
                    idx.Add(i);
                }
            }

            string s = new string(chars.ToArray());
            LooseMatch? best = null;
            int from = 0;

            while (true)
            {
                int k = s.IndexOf(n, from, StringComparison.Ordinal);
                if (k == -1) break;

                var cand = new LooseMatch(idx[k], idx[k + n.Length - 1] + 1);
                if (best == null || Math.Abs(cand.Start - near) < Math.Abs(best.Start - near))
                {
                    best = cand;
                }
                from = k + 1;
            }

            return best;
        }

        public static int ShiftOffset(int o, int a, int b, int len)
        {
            if (o <= a) return o;
            if (o >= b) return o + len - (b - a);
            return a + len;
        }
    }
}
