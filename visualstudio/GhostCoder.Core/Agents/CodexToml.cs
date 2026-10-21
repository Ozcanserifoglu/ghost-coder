using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace GhostCoder.Core.Agents
{
    /// <summary>
    /// Edits our server in Codex's ~/.codex/config.toml: the [mcp_servers.ghost-coder] table (and any
    /// [mcp_servers.ghost-coder.*] sub-table), line by line, leaving every other line byte for byte as it was.
    /// Not a TOML parser: when the file defines ghost-coder in a form this cannot edit safely (dotted keys, an
    /// inline mcp_servers table), it refuses instead of guessing.
    /// </summary>
    public static class CodexToml
    {
        // [mcp_servers.ghost-coder] or a sub-table of it, the name bare or quoted, with an optional comment.
        private static readonly Regex OurHeader = new Regex(
            @"^\s*\[\s*mcp_servers\s*\.\s*(?:ghost-coder|""ghost-coder""|'ghost-coder')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$");
        private static readonly Regex AnyHeader = new Regex(@"^\s*\[");
        private static readonly Regex CommandLine = new Regex(@"^\s*command\s*=\s*(.*)$");
        // Forms we do not edit: mcp_servers = {...}, mcp_servers.ghost-coder.x = ..., ghost-coder = {...} under [mcp_servers].
        private static readonly Regex Unsupported = new Regex(
            @"^\s*(?:mcp_servers\s*=|mcp_servers\s*\.\s*[""']?ghost-coder\b|[""']?ghost-coder[""']?\s*[.=])");

        /// <summary>The command of our server, or null when the file has no ghost-coder table.</summary>
        public static string? ReadCommand(string text, out bool present)
        {
            var lines = SplitLines(text, out _);
            present = false;
            bool inOurs = false;
            foreach (string line in lines)
            {
                if (AnyHeader.IsMatch(line))
                {
                    inOurs = OurHeader.IsMatch(line);
                    present |= inOurs;
                    continue;
                }
                if (!inOurs) continue;
                var m = CommandLine.Match(line);
                if (m.Success) return ParseString(m.Groups[1].Value);
            }
            return null;
        }

        /// <summary>The file with our table set to run <paramref name="command"/> (replaced in place, else appended).</summary>
        public static string SetServer(string text, string command)
        {
            var block = new[] { "[mcp_servers.ghost-coder]", $"command = {Quote(command)}" };
            var lines = RemoveOurs(text, out string newline, out int firstAt);
            if (firstAt >= 0)
            {
                lines.InsertRange(firstAt, block);
                int next = firstAt + block.Length;
                if (next < lines.Count && lines[next].Trim().Length > 0) lines.Insert(next, string.Empty); // before the next table
            }
            else
            {
                while (lines.Count > 0 && lines[lines.Count - 1].Trim().Length == 0) lines.RemoveAt(lines.Count - 1);
                if (lines.Count > 0) lines.Add(string.Empty);
                lines.AddRange(block);
            }
            return string.Join(newline, lines) + newline;
        }

        /// <summary>The file without our table(s); unchanged text if there were none.</summary>
        public static string RemoveServer(string text)
        {
            var lines = RemoveOurs(text, out string newline, out int firstAt);
            if (firstAt < 0) return text;
            while (lines.Count > 0 && lines[lines.Count - 1].Trim().Length == 0) lines.RemoveAt(lines.Count - 1);
            return lines.Count == 0 ? string.Empty : string.Join(newline, lines) + newline;
        }

        private static List<string> RemoveOurs(string text, out string newline, out int firstAt)
        {
            var kept = new List<string>();
            firstAt = -1;
            bool inOurs = false;
            foreach (string line in SplitLines(text, out newline))
            {
                if (AnyHeader.IsMatch(line))
                {
                    inOurs = OurHeader.IsMatch(line);
                    if (inOurs && firstAt < 0) firstAt = kept.Count;
                }
                if (inOurs) continue;
                if (Unsupported.IsMatch(line))
                {
                    throw new AgentConfigException(
                        "config.toml defines ghost-coder or mcp_servers in a form Ghost Coder can't edit safely. Change it by hand.");
                }
                kept.Add(line);
            }
            return kept;
        }

        private static List<string> SplitLines(string text, out string newline)
        {
            newline = text.Contains("\r\n") ? "\r\n" : "\n";
            var lines = text.Replace("\r\n", "\n").Split('\n').ToList();
            if (lines.Count > 0 && lines[lines.Count - 1].Length == 0) lines.RemoveAt(lines.Count - 1); // final newline
            return lines;
        }

        /// <summary>A TOML basic string.</summary>
        public static string Quote(string value)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in value)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    default:
                        if (char.IsControl(c)) sb.Append("\\u").Append(((int)c).ToString("X4", CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }

        /// <summary>A one-line TOML string value (basic or literal, then an optional comment); null if it is not one.</summary>
        private static string? ParseString(string raw)
        {
            raw = raw.Trim();
            if (raw.StartsWith("'", StringComparison.Ordinal))
            {
                int end = raw.IndexOf('\'', 1);
                return end > 0 ? raw.Substring(1, end - 1) : null;
            }
            if (!raw.StartsWith("\"", StringComparison.Ordinal)) return null;
            var sb = new StringBuilder();
            for (int i = 1; i < raw.Length; i++)
            {
                char c = raw[i];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                if (++i >= raw.Length) return null;
                switch (raw[i])
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case 'n': sb.Append('\n'); break;
                    case 't': sb.Append('\t'); break;
                    case 'r': sb.Append('\r'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u' when i + 4 < raw.Length
                        && int.TryParse(raw.Substring(i + 1, 4), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out int code):
                        sb.Append((char)code);
                        i += 4;
                        break;
                    default: return null;
                }
            }
            return null;
        }
    }
}
