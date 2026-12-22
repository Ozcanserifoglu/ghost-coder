using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using GhostCoder.Core.Agents;

namespace GhostCoder.Core.Planning
{
    public readonly struct CodeLine
    {
        public CodeLine(int number, string text)
        {
            Number = number;
            Text = text;
        }

        /// <summary>From 1.</summary>
        public int Number { get; }
        public string Text { get; }
    }

    /// <summary>
    /// "Explain this line": which line, and what is sent to the model (only the step, never the file). The same as
    /// src/explain.js, checked by shared/testcases/explain.json; the prompt is shared/prompts/explain.md.
    /// </summary>
    public static class LineExplainer
    {
        /// <summary>The answer is 2-4 sentences; the rest is room for the model's thinking.</summary>
        public const int MaxTokens = 4000;
        private const int MaxCode = 8000;

        /// <summary>The line of <paramref name="text"/> that holds <paramref name="index"/>.</summary>
        public static CodeLine LineAt(string text, int index)
        {
            int at = Math.Max(0, Math.Min(index, text.Length));
            int number = text.Take(at).Count(c => c == '\n') + 1;
            return new CodeLine(number, text.Split('\n')[number - 1].Trim());
        }

        /// <summary>The line to type next: the one with the first character that is not whitespace from <paramref name="index"/> on (else the last one).</summary>
        public static CodeLine CurrentLine(string code, int index)
        {
            int at = Math.Max(0, Math.Min(index, code.Length));
            while (at < code.Length && char.IsWhiteSpace(code[at])) at++;
            return LineAt(code, at < code.Length ? at : code.TrimEnd().Length);
        }

        public static string BuildMessage(string? file, string title, string? explanation, string code, CodeLine line, string typed)
        {
            string shown = code.Length > MaxCode ? code.Substring(0, MaxCode) + "\n(cut)" : code;
            var sb = new StringBuilder();
            sb.Append($"File: {(string.IsNullOrEmpty(file) ? "(the open file)" : file)}\nStep: {title}\n");
            if (!string.IsNullOrEmpty(explanation)) sb.Append($"What the step does: {explanation}\n");
            sb.Append($"\n<code>\n{shown}\n</code>\n\nThe line to explain (line {line.Number}):\n<line>\n{line.Text}\n</line>");
            if (typed.Length > 0) sb.Append($"\n\nThe student typed this instead:\n<typed>\n{typed}\n</typed>");
            return sb.ToString();
        }

        /// <summary>The Claude Code command line: one answer, no tools, no MCP servers, nothing kept.</summary>
        public static IReadOnlyList<string> ClaudeArgs(string system, string user) => new[]
        {
            "-p", user, "--system-prompt", system, "--tools", string.Empty, "--strict-mcp-config",
            "--output-format", "text", "--no-session-persistence",
        };

        /// <summary>Asks Claude Code; blocks until it answers (call it off the UI thread).</summary>
        public static string AskClaudeCode(IAgentCli cli, string system, string user)
        {
            string claude = cli.Find("claude") ?? throw new AgentConfigException("The claude command was not found.");
            var r = cli.Run(claude, ClaudeArgs(system, user));
            string answer = r.StdOut.Trim(); // stderr may hold a warning (e.g. about the sign-in)
            if (r.ExitCode == 0 && answer.Length > 0) return answer;
            string detail = r.Output.Length > 200 ? r.Output.Substring(0, 200) : r.Output;
            throw new AgentConfigException("Claude Code gave no answer" + (detail.Length > 0 ? ": " + detail : "."));
        }
    }
}
