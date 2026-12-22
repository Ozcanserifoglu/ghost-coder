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

        private static readonly HashSet<string> MultiCharOps = new HashSet<string>(StringComparer.Ordinal)
        {
            "==", "!=", "<=", ">=", "=>", "->", "::", "&&", "||", "??", "?.",
            "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
            "<<", ">>", "**", "..", "//", "/*", "*/", "</", "/>", ":=", "<>"
        };

        public static bool IsWord(char c) =>
            char.IsLetterOrDigit(c) || c == '_' || c == '$';

        private static bool IsDigit(char c) => c >= '0' && c <= '9';

        private static bool IsStringPrefix(char c) =>
            c == '$' || c == '@' || c == 'f' || c == 'r' || c == 'b' || c == 'u' || c == 'L';

        public static bool IsIndentSensitiveFile(string? filePath)
        {
            if (string.IsNullOrEmpty(filePath)) return false;
            string ext = System.IO.Path.GetExtension(filePath);
            return ext.Equals(".yml", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".yaml", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".py", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".pyw", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".pyi", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".sass", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".pug", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsCssSensitiveFile(string? filePath)
        {
            if (string.IsNullOrEmpty(filePath)) return false;
            string ext = System.IO.Path.GetExtension(filePath);
            return ext.Equals(".css", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".scss", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".sass", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".less", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".pcss", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".styl", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsMarkupSensitiveFile(string? filePath)
        {
            if (string.IsNullOrEmpty(filePath)) return false;
            string ext = System.IO.Path.GetExtension(filePath);
            return IsStrictMarkupFile(filePath)
                || ext.Equals(".jsx", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".tsx", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".vue", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".svelte", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".cshtml", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".razor", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsStrictMarkupFile(string? filePath)
        {
            if (string.IsNullOrEmpty(filePath)) return false;
            string ext = System.IO.Path.GetExtension(filePath);
            return ext.Equals(".html", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".htm", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".xml", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".xaml", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".axaml", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".csproj", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".vbproj", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".fsproj", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".props", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".targets", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".svg", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsShellSensitiveFile(string? filePath)
        {
            if (string.IsNullOrEmpty(filePath)) return false;
            string ext = System.IO.Path.GetExtension(filePath);
            return ext.Equals(".sh", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".bash", StringComparison.OrdinalIgnoreCase)
                || ext.Equals(".zsh", StringComparison.OrdinalIgnoreCase);
        }

        public static int BaseIndentAt(string? fullText, int offset)
        {
            if (string.IsNullOrEmpty(fullText) || offset <= 0) return 0;
            int lim = Math.Min(offset, fullText!.Length);
            int lineStart = lim;
            while (lineStart > 0 && fullText[lineStart - 1] != '\n' && fullText[lineStart - 1] != '\r')
            {
                lineStart--;
            }
            for (int k = lineStart; k < lim; k++)
            {
                if (fullText[k] != ' ' && fullText[k] != '\t') return 0;
            }
            return lim - lineStart;
        }

        /// <summary>
        /// Marks boundaries (open &lt; idx &lt;= close) inside matched string literals so spaces inside
        /// strings are matched verbatim while comments and template ${...} expressions are excluded.
        /// </summary>
        public static bool[] StringMask(string code, bool hashComments = false)
        {
            int n = code.Length;
            var mask = new bool[n + 1];
            int i = 0;
            var tplBraceStack = new Stack<int>();

            int ScanBacktick(int start)
            {
                int p = start;
                while (p < n)
                {
                    if (code[p] == '\\')
                    {
                        mask[p] = true;
                        if (p + 1 < n) mask[p + 1] = true;
                        p += 2;
                        continue;
                    }
                    if (code[p] == '$' && p + 1 < n && code[p + 1] == '{')
                    {
                        mask[p] = true;
                        tplBraceStack.Push(1);
                        return p + 2;
                    }
                    if (code[p] == '`')
                    {
                        mask[p] = true;
                        return p + 1;
                    }
                    mask[p] = true;
                    p++;
                }
                return n;
            }

            while (i < n)
            {
                char c = code[i];
                if (c == '/' && i + 1 < n && code[i + 1] == '/')
                {
                    while (i < n && code[i] != '\n') i++;
                    continue;
                }
                if (c == '/' && i + 1 < n && code[i + 1] == '*')
                {
                    int e = code.IndexOf("*/", i + 2, StringComparison.Ordinal);
                    i = e == -1 ? n : e + 2;
                    continue;
                }
                if (hashComments && c == '#')
                {
                    while (i < n && code[i] != '\n') i++;
                    continue;
                }
                if (tplBraceStack.Count > 0)
                {
                    if (c == '{')
                    {
                        tplBraceStack.Push(tplBraceStack.Pop() + 1);
                        i++;
                        continue;
                    }
                    if (c == '}')
                    {
                        int depth = tplBraceStack.Pop() - 1;
                        if (depth == 0)
                        {
                            i = ScanBacktick(i + 1);
                            continue;
                        }
                        tplBraceStack.Push(depth);
                        i++;
                        continue;
                    }
                }
                if (c == '`')
                {
                    i = ScanBacktick(i + 1);
                    continue;
                }
                if (c == '"' || c == '\'')
                {
                    if (c == '\'' && i > 0 && IsWord(code[i - 1]))
                    {
                        bool isPrefix = IsStringPrefix(code[i - 1]) && (i == 1 || !IsWord(code[i - 2]));
                        if (!isPrefix) { i++; continue; }
                    }
                    bool triple = i + 2 < n && code[i + 1] == c && code[i + 2] == c;
                    string q = triple ? new string(c, 3) : c.ToString();
                    int start = i + q.Length;
                    int p = start;
                    int closed = -1;
                    while (p < n)
                    {
                        if (code[p] == '\\') { p += 2; continue; }
                        if (p + q.Length <= n && string.CompareOrdinal(code, p, q, 0, q.Length) == 0)
                        {
                            closed = p;
                            break;
                        }
                        if (!triple && code[p] == '\n') break;
                        p++;
                    }
                    if (closed != -1)
                    {
                        for (int k = start; k <= closed; k++) mask[k] = true;
                        i = closed + q.Length;
                        continue;
                    }
                }
                i++;
            }

            return mask;
        }

        private static bool IsCssReqPrev(char c) =>
            IsWord(c) || c == ')' || c == '%' || c == ']' || c == '*' || c == '&' || c == '"' || c == '\'' || c == '+' || c == '-';

        private static bool IsCssReqNext(char c) =>
            IsWord(c) || c == '#' || c == '.' || c == ':' || c == '[' || c == '*' || c == '&' || c == '(' || c == '"' || c == '\'' || c == '+' || c == '-';

        private static bool IsCssNoWsPrevJoin(char c) =>
            IsWord(c) || c == ')' || c == '%' || c == ']' || c == '*' || c == '&';

        private static bool IsCssNoWsNextJoin(char c) =>
            c == '#' || c == '.' || c == ':' || c == '[' || c == '(' || c == '%';

        private static bool IsCssNoWsPrevPrefix(char c) =>
            c == '.' || c == '#' || c == '@' || c == ':' || c == '-';

        private static bool IsCssNoWsNextPrefix(char c) =>
            IsWord(c) || c == '#' || c == '.' || c == ':' || c == '[' || c == '-' || c == '*' || c == '&';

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
            if (m.Success)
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
            bool indentSensitive = false,
            bool cssSensitive = false,
            bool markupSensitive = false,
            bool strictMarkup = false,
            bool shellSensitive = false,
            int baseIndent = 0)
        {
            int i = 0;
            int j = 0;
            var holes = new List<BracketHole>();
            int? prevTIndent = null;
            int? prevYIndent = null;
            bool[] inString = StringMask(target, indentSensitive || shellSensitive);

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
                        return Fail(ti, j, "New line needed here (indentation matters in this file)");
                    }
                    if (j > 0 && typedHadNl && !targetHadNl)
                    {
                        return Fail(i, tj, "Unexpected new line");
                    }
                    if (targetHadNl || j == 0)
                    {
                        int tIndent = LineIndentAt(target, tj);
                        int yIndent = LineIndentAt(typed, ti);
                        if (j == 0 && !typedHadNl && yIndent == 0 && baseIndent > 0)
                        {
                            yIndent = baseIndent;
                        }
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

                if (j > 0 && inString[j])
                {
                    if (targetWs && !typedWs) return Fail(ti, j, "A space is needed here");
                    if (typedWs && !targetWs) return Fail(i, tj, "No space here");
                    if (targetWs && typedWs && !targetHadNl && !typedHadNl
                        && !string.Equals(typed.Substring(i, ti - i), target.Substring(j, tj - j), StringComparison.Ordinal))
                    {
                        return Fail(i, j, "Exact spacing is needed inside strings");
                    }
                }

                if (targetWs && !typedWs && j > 0)
                {
                    if (IsWord(prev) && IsWord(next))
                    {
                        return Fail(ti, j, "A space is needed here");
                    }
                    if (cssSensitive && IsCssReqPrev(prev) && IsCssReqNext(next))
                    {
                        return Fail(ti, j, "A space is needed here");
                    }
                    if (markupSensitive && (prev == '"' || prev == '\'' || prev == '}') && IsWord(next))
                    {
                        return Fail(ti, j, "A space is needed here");
                    }
                    if (shellSensitive && (prev == '[' || next == ']'))
                    {
                        return Fail(ti, j, "A space is needed here");
                    }
                }

                if (typedWs && !targetWs && j > 0)
                {
                    if (IsWord(prev) && IsWord(next))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if (MultiCharOps.Contains(prev.ToString() + next))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if ((IsDigit(prev) && next == '.') || (prev == '.' && IsDigit(next)))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if (IsStringPrefix(prev) && (next == '"' || next == '\'') && (j == 1 || !IsWord(target[j - 2])))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if (cssSensitive && (
                        (IsCssNoWsPrevJoin(prev) && IsCssNoWsNextJoin(next))
                        || (IsCssNoWsPrevPrefix(prev) && IsCssNoWsNextPrefix(next))
                        || (IsWord(prev) && next == '-')))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if (markupSensitive && (
                        (prev == '<' && (IsWord(next) || next == '/' || next == '!' || next == '?'))
                        || (prev == '/' && j >= 2 && target[j - 2] == '<' && IsWord(next))))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if (strictMarkup && (
                        (IsWord(prev) && (next == '-' || next == ':'))
                        || ((prev == '-' || prev == ':') && IsWord(next))))
                    {
                        return Fail(i, tj, "No space here");
                    }
                    if (shellSensitive && (
                        (IsWord(prev) && next == '=')
                        || (prev == '=' && (IsWord(next) || next == '"' || next == '\'' || next == '$'))
                        || (prev == '-' && IsWord(next))))
                    {
                        return Fail(i, tj, "No space here");
                    }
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

        /// <summary>
        /// Computes the exact text to insert when accepting the current ghost suggestion (e.g. pressing Tab).
        /// Matches src/matcher.js acceptChunk 1-to-1.
        /// </summary>
        public static string AcceptChunk(
            string target,
            int k,
            bool typedEndsWithWsOrEmpty,
            GhostMode mode = GhostMode.Line,
            bool indentSensitive = false,
            bool nested = false,
            Dictionary<int, int>? pairs = null,
            int? limit = null,
            bool isStepStart = false)
        {
            int lim = limit ?? target.Length;
            if (k >= lim) return string.Empty;

            string rest = target.Substring(k, lim - k);
            if (string.IsNullOrWhiteSpace(rest)) return string.Empty;

            GhostMode effectiveMode = mode == GhostMode.Word ? GhostMode.Word : GhostMode.Line;
            int nl = rest.IndexOf('\n');
            string lineRest = nl == -1 ? rest : rest.Substring(0, nl);

            int start;
            string prefix = "";

            if (!string.IsNullOrWhiteSpace(lineRest))
            {
                var matchWs = Regex.Match(lineRest, @"^\s*");
                int lead = matchWs.Length;
                if (indentSensitive && !isStepStart)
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
                int p = k + nl + 1;
                int lineStart = p;
                while (p < lim && IsWs(target[p]))
                {
                    if (target[p] == '\n') lineStart = p + 1;
                    p++;
                }
                if (p >= lim) return string.Empty;

                int nlCount = 0;
                for (int x = k; x < lineStart; x++)
                {
                    if (target[x] == '\n') nlCount++;
                }
                string indent = target.Substring(lineStart, p - lineStart).Replace("\r", "");
                prefix = new string('\n', Math.Max(1, nlCount)) + indent;
                start = p;
            }

            string text = "";
            int idx = start;
            while (idx < lim && target[idx] != '\n')
            {
                if (nested && pairs != null && pairs.TryGetValue(idx, out int closeIdx) && closeIdx < lim)
                {
                    text += target[idx].ToString() + target[closeIdx].ToString();
                    idx = closeIdx + 1;
                    if (effectiveMode == GhostMode.Word) break;
                    continue;
                }
                text += target[idx];
                idx++;
            }

            text = Regex.Replace(text, @"[ \t\r]+$", "");

            if (effectiveMode == GhostMode.Word)
            {
                var m = Regex.Match(text, indentSensitive
                    ? @"^([ \t]+|[A-Za-z0-9_$]+|[([{][)\]}]|\S)"
                    : @"^([A-Za-z0-9_$]+|[([{][)\]}]|\S)");
                if (m.Success)
                {
                    text = m.Value;
                }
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
