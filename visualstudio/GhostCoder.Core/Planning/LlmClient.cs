using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using GhostCoder.Core.Models;
using GhostCoder.Core.Security;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Planning
{
    /// <summary>
    /// Direct Anthropic Messages API client (the Ctrl+Alt+G path; agents use MCP instead).
    /// Raw HTTP on purpose: this assembly loads inside devenv.exe, where the official SDK's
    /// System.Text.Json / System.Memory dependencies would have to coexist with VS's own copies.
    /// </summary>
    public class LlmClient
    {
        // The same default as the VS Code extension (ghostCoder.model); the panel lets the user pick another one.
        public const string DefaultModel = "claude-sonnet-5-5";

        // The models that take the server-side fallback (a safety classifier declined: the API re-serves the request).
        private static readonly string[] FallbackModels = { "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5" };

        // Thinking is always on for this model, so a plan can take minutes; HttpClient's 100 s default is too short.
        private static readonly HttpClient HttpClient = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };

        internal static HttpClient Http => HttpClient;

        // Shared with the VS Code extension: shared/prompts (see PromptTemplates).
        public static string SystemPrompt(string language = "English") => PromptTemplates.SystemPrompt(language);

        /// <summary>Total size of the other open files sent with a request; a file that doesn't fit is left out.</summary>
        public const int OtherFilesBudget = 40000;
        private const int MaxFileChars = 120000; // a bigger current file is cut to the lines around the cursor
        private const int LinesAroundCursor = 800;

        /// <summary>
        /// The open files (other than the current one) to send, in order, while they fit the budget. Files that usually
        /// hold passwords or keys stay here.
        /// </summary>
        public static List<(string Path, string Text)> PickOtherFiles(IEnumerable<(string Path, string Text)> open)
        {
            var result = new List<(string Path, string Text)>();
            int budget = OtherFilesBudget;
            foreach (var f in open)
            {
                if (f.Text.Length > budget || SecretFiles.IsSecret(f.Path)) continue;
                budget -= f.Text.Length;
                result.Add(f);
            }
            return result;
        }

        /// <summary>
        /// The user message of a plan request: the same text as the VS Code extension's buildUserMessage (src/llm.js),
        /// checked by shared/testcases/user-message.json. Lines end with "\n" only.
        /// </summary>
        public static string BuildUserMessage(
            string fileName,
            string languageId,
            string fileText,
            int cursorLine,
            string selection,
            string prompt,
            IEnumerable<string>? projectFiles = null,
            IEnumerable<(string Path, string Text)>? otherFiles = null)
        {
            string content = fileText;
            string note = string.Empty;
            if (content.Length > MaxFileChars)
            {
                string[] lines = fileText.Split('\n');
                int from = Math.Max(0, cursorLine - LinesAroundCursor);
                int to = Math.Min(lines.Length, cursorLine + LinesAroundCursor);
                content = string.Join("\n", lines, from, Math.Max(0, to - from));
                note = $"(File truncated: showing lines {from + 1}-{to} of {lines.Length}.)\n";
            }

            var sb = new StringBuilder();
            var files = projectFiles?.ToList();
            if (files != null && files.Count > 0)
            {
                sb.Append("Project files (relative to project root):\n").Append(string.Join("\n", files)).Append("\n\n");
            }
            else
            {
                sb.Append("No project folder is open: only the current file is available, do not create or delete files.\n\n");
            }
            foreach (var f in otherFiles ?? Enumerable.Empty<(string Path, string Text)>())
            {
                sb.Append($"<other_open_file path=\"{f.Path}\">\n{f.Text}\n</other_open_file>\n");
            }

            sb.Append($"Currently open file: {fileName}\n");
            sb.Append($"Language: {languageId}\n");
            sb.Append($"Cursor is at line {cursorLine + 1}.\n");
            if (!string.IsNullOrEmpty(selection))
            {
                sb.Append($"Selected text:\n<selection>\n{selection}\n</selection>\n");
            }
            sb.Append(note);
            sb.Append($"\n<file>\n{content}\n</file>\n\nTask:\n{prompt}");
            return sb.ToString();
        }

        /// <summary>The request again, after the plan it gave did not fit the files.</summary>
        public static string BuildRetryMessage(string message, IEnumerable<string> errors) =>
            message + "\n\nA plan you made for this task was rejected because it does not fit the files. "
            + "Return a complete corrected plan. Problems:\n- " + string.Join("\n- ", errors);

        public async Task<Plan> GeneratePlanAsync(
            string apiKey,
            string prompt,
            string model = DefaultModel,
            int maxTokens = 16000,
            string language = "English",
            string? effort = null,
            CancellationToken cancellationToken = default)
        {
            return ParsePlan(await AskAsync(apiKey, SystemPrompt(language), prompt, model, maxTokens, effort,
                "The plan was cut off (max_tokens reached). Try a smaller task.", cancellationToken).ConfigureAwait(false));
        }

        /// <summary>One question, one text answer. <paramref name="cutOff"/>: the error when the answer didn't fit.</summary>
        public async Task<string> AskAsync(
            string apiKey,
            string system,
            string user,
            string model,
            int maxTokens,
            string? effort,
            string cutOff,
            CancellationToken cancellationToken = default)
        {
            bool fallback = FallbackModels.Contains(model);
            var payload = new JObject
            {
                ["model"] = model,
                ["max_tokens"] = maxTokens,
                ["system"] = system,
                ["messages"] = new JArray
                {
                    new JObject { ["role"] = "user", ["content"] = user }
                },
            };
            if (!string.IsNullOrEmpty(effort) && ModelCatalog.Efforts.Contains(effort)) payload["output_config"] = new JObject { ["effort"] = effort };
            // If a safety classifier declines, let the API re-serve the request on a suitable model.
            if (fallback) payload["fallbacks"] = "default";

            using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.anthropic.com/v1/messages")
            {
                Content = new StringContent(payload.ToString(Formatting.None), Encoding.UTF8, "application/json")
            };
            request.Headers.Add("x-api-key", apiKey);
            request.Headers.Add("anthropic-version", "2023-06-01");
            if (fallback) request.Headers.Add("anthropic-beta", "server-side-fallback-2026-07-01");

            using var response = await HttpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
            string responseBody = await response.Content.ReadAsStringAsync().ConfigureAwait(false);

            if (!response.IsSuccessStatusCode)
            {
                // Only the API's error message, never the request (it carries the key in a header).
                string message = responseBody;
                try { message = JObject.Parse(responseBody)["error"]?["message"]?.ToString() ?? responseBody; }
                catch (JsonException) { }
                throw new InvalidOperationException($"Anthropic API error ({(int)response.StatusCode}): {message}");
            }

            var json = JObject.Parse(responseBody);
            string? stopReason = json["stop_reason"]?.ToString();
            if (stopReason == "refusal")
            {
                string? explanation = json["stop_details"]?["explanation"]?.ToString();
                throw new InvalidOperationException($"The model declined this request.{(string.IsNullOrEmpty(explanation) ? "" : " " + explanation)}");
            }
            if (stopReason == "max_tokens")
            {
                throw new InvalidOperationException(cutOff);
            }

            // Thinking blocks come first; the plan is in the text block(s).
            return string.Concat(
                (json["content"] as JArray ?? new JArray())
                    .Where(c => c["type"]?.ToString() == "text")
                    .Select(c => c["text"]?.ToString()));
        }

        public static Plan ParsePlan(string raw)
        {
            int first = raw.IndexOf('{');
            int last = raw.LastIndexOf('}');
            if (first == -1 || last <= first)
            {
                throw new InvalidOperationException("The model did not return a valid JSON plan.");
            }

            string jsonStr = raw.Substring(first, last - first + 1);
            var obj = JObject.Parse(jsonStr);
            return PlanNormalizer.Normalize(obj);
        }
    }
}
