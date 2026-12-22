using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using GhostCoder.Core.Agents;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Planning
{
    /// <summary>
    /// "Explain this line" without an API key: one question to a connected agent's own command, without tools. The same as
    /// the second half of src/explain.js, checked by shared/testcases/explain.json.
    /// </summary>
    public static class AgentAsker
    {
        // An agent starts up and thinks: slower than its other commands.
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(90);
        private const int MaxOutput = 40000;

        private static readonly string[] CodexOff =
        {
            "shell_tool", "apps", "plugins", "hooks", "memories", "multi_agent", "image_generation", "browser_use", "computer_use",
        };

        private const string AgySettings = "{\"allowNonWorkspaceAccess\":false,\"permissions\":{\"allow\":[],\"ask\":[],\"deny\":"
            + "[\"read_file(*)\",\"write_file(*)\",\"command(*)\",\"mcp(*)\",\"read_url(*)\",\"execute_url(*)\"]}}";

        private const string GeminiPolicy = "# Ghost Coder, \"Explain this line\": Gemini CLI answers without using any tool.\n"
            + "[[rule]]\ntoolName = \"*\"\ndecision = \"deny\"\npriority = 999\n";

        // Command -> name, and how the user signs in again (Claude Code says so itself).
        private static readonly Dictionary<string, (string Name, string? Login)> Askers = new Dictionary<string, (string, string?)>
        {
            ["claude"] = ("Claude Code", null),
            ["codex"] = ("Codex", "codex login"),
            ["gemini"] = ("Gemini CLI", "gemini"),
            ["agy"] = ("Antigravity CLI", "agy login"),
        };

        /// <summary>
        /// Which connected agent is asked: the one that made the running plan (<paramref name="first"/>, as the bridge named
        /// it), then in the order the user connected them. Only those whose command is installed. Null: none.
        /// </summary>
        public static string? Pick(IEnumerable<string> connected, string? first, IReadOnlyList<string> order, Func<string, bool> hasCommand)
        {
            string top = (first ?? string.Empty).ToLowerInvariant();
            var ranks = order.ToList();
            return connected
                .OrderBy(id => top.Contains(id) ? -1 : ranks.Contains(id) ? ranks.IndexOf(id) : ranks.Count)
                .Select(id => id == "antigravity" ? "agy" : id) // the editor has no command; its CLI uses the same account
                .FirstOrDefault(id => Askers.ContainsKey(id) && hasCommand(id));
        }

        /// <summary>The command line, and the question when it goes to stdin (npm's .cmd shims can't take it as an argument).</summary>
        public static (IReadOnlyList<string> Args, string StdIn) Command(string id, string system, string user, string policyFile)
        {
            string both = system + "\n\n" + user;
            switch (id)
            {
                case "claude":
                    return (new[]
                    {
                        "-p", user, "--system-prompt", system, "--tools", string.Empty, "--strict-mcp-config",
                        "--output-format", "text", "--no-session-persistence",
                    }, string.Empty);
                case "codex":
                    // -c features.x=false and not --disable x: a version that doesn't know x ignores it.
                    return (new[]
                    {
                        "exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
                        "--ignore-rules", "--color", "never", "-c", "web_search=disabled", "-c", "model_reasoning_effort=low",
                    }.Concat(CodexOff.SelectMany(f => new[] { "-c", $"features.{f}=false" })).Concat(new[] { "-" }).ToList(), both);
                case "gemini":
                    return (new[]
                    {
                        "--policy", policyFile, "--skip-trust", "--allowed-mcp-server-names", "none", "--extensions", "none", "-o", "json",
                    }, both);
                case "agy":
                    return (new[]
                    {
                        "--sandbox", "--disable-slash-commands", "--effort", "low", "--settings", AgySettings,
                        "--output-format", "json", "-p", both,
                    }, string.Empty);
                default:
                    throw new ArgumentException($"Unknown agent: {id}", nameof(id));
            }
        }

        /// <summary>The agent's answer from its finished run; AgentConfigException with a text for the user when there is none.</summary>
        public static string ReadAnswer(string id, CliResult r)
        {
            // Only stdout is the answer: stderr may hold a warning (e.g. about the sign-in).
            string? text = r.ExitCode == 0 ? r.StdOut : null;
            if (id == "gemini")
            {
                // Gemini CLI can crash while it exits on Windows, after the complete answer: the JSON counts, not the exit code.
                text = StringOf(ParseJson(r.StdOut)?["response"]);
            }
            else if (id == "agy")
            {
                var j = ParseJson(r.StdOut);
                text = r.ExitCode == 0 && StringOf(j?["status"]) == "SUCCESS" ? StringOf(j!["response"]) : null;
            }
            text = text?.Trim();
            if (!string.IsNullOrEmpty(text)) return text!;

            var (name, login) = Askers[id];
            if (id == "gemini" && r.Output.Contains("UNSUPPORTED_CLIENT"))
            {
                throw new AgentConfigException("Google no longer supports Gemini CLI for this account. Connect the Antigravity CLI instead.");
            }
            if (login != null && Regex.IsMatch(r.Output, "sign(ing)? in|log(ging)? in|logged out|unauthorized|unauthenticated", RegexOptions.IgnoreCase))
            {
                throw new AgentConfigException($"{name} needs you to sign in again: run \"{login}\" in a terminal.");
            }
            string detail = r.Output.Length > 200 ? r.Output.Substring(0, 200) : r.Output;
            throw new AgentConfigException($"{name} gave no answer" + (detail.Length > 0 ? ": " + detail : "."));
        }

        /// <summary>
        /// Asks an agent's command; blocks until it answers (call it off the UI thread).
        /// <paramref name="ghostHome"/>: ~/.ghost-coder.
        /// </summary>
        public static string Ask(IAgentCli cli, string id, string system, string user, string ghostHome)
        {
            string file = cli.Find(id) ?? throw new AgentConfigException($"The {id} command was not found.");
            // An empty folder of our own: no project, no AGENTS.md / GEMINI.md of the user's folders.
            string cwd = Path.Combine(ghostHome, "ask");
            Directory.CreateDirectory(cwd);
            string policy = Path.Combine(ghostHome, "gemini-no-tools.toml");
            if (id == "gemini") File.WriteAllText(policy, GeminiPolicy, new UTF8Encoding(false));
            var (args, stdIn) = Command(id, system, user, policy);
            var r = cli.Run(file, args, new CliOptions { StdIn = stdIn, WorkingDirectory = cwd, Timeout = Timeout, MaxOutput = MaxOutput });
            if (id == "agy") ForgetConversation(cli, file, StringOf(ParseJson(r.StdOut)?["conversation_id"]));
            return ReadAnswer(id, r);
        }

        // agy keeps every question in its list of conversations: take ours out again. The answer doesn't wait for that.
        private static void ForgetConversation(IAgentCli cli, string agy, string? conversation)
        {
            if (!Guid.TryParseExact(conversation, "D", out _)) return;
            _ = Task.Run(() =>
            {
                try
                {
                    cli.Run(agy, new[] { "conversations", "clean", "--yes", conversation! });
                }
                catch (Exception ex) when (ex is AgentConfigException || ex is IOException || ex is InvalidOperationException
                    || ex is System.ComponentModel.Win32Exception)
                {
                    System.Diagnostics.Trace.WriteLine($"Ghost Coder: couldn't remove the question from agy's conversations: {ex.Message}");
                }
            });
        }

        private static string? StringOf(JToken? token) => token?.Type == JTokenType.String ? (string?)token : null;

        private static JObject? ParseJson(string text)
        {
            int at = text.IndexOf('{');
            if (at < 0) return null;
            try
            {
                return JObject.Parse(text.Substring(at));
            }
            catch (JsonException)
            {
                return null;
            }
        }
    }
}
