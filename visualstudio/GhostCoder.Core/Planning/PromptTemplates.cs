using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Planning
{
    /// <summary>
    /// The LLM prompts from shared/prompts (embedded), the same templates the VS Code extension uses (src/llm.js).
    /// {{name}} placeholders are filled in one pass, so a value (e.g. the language setting) is never expanded again.
    /// </summary>
    public static class PromptTemplates
    {
        private static readonly Regex Placeholder = new Regex(@"\{\{(\w+)\}\}");
        private static readonly Lazy<string> Rules = new Lazy<string>(() => Read("plan-rules.md"));
        private static readonly Lazy<string> SystemTemplate = new Lazy<string>(() => Read("system.md"));
        private static readonly Lazy<JObject> Variants = new Lazy<JObject>(() => JObject.Parse(Read("variants.json")));

        /// <param name="agent">true for agents over MCP (paths relative to project_root), false for the editor's own API mode.</param>
        public static string PlanRules(string language, bool agent)
        {
            var vars = new Dictionary<string, string> { ["language"] = language };
            foreach (var p in (JObject)Variants.Value[agent ? "agent" : "editor"]!)
            {
                vars[p.Key] = (string)p.Value!;
            }
            return Render(Rules.Value, vars);
        }

        public static string SystemPrompt(string language) =>
            Render(SystemTemplate.Value, new Dictionary<string, string>
            {
                ["language"] = language,
                ["planRules"] = PlanRules(language, false)
            });

        /// <summary>The system prompt of "Explain this line".</summary>
        public static string ExplainPrompt(string language) =>
            Render(Read("explain.md"), new Dictionary<string, string> { ["language"] = language });

        public static string Render(string template, IReadOnlyDictionary<string, string> vars) =>
            Placeholder.Replace(template, m => vars.TryGetValue(m.Groups[1].Value, out var v)
                ? v
                : throw new InvalidOperationException($"Unknown prompt placeholder: {m.Value}"));

        private static string Read(string file)
        {
            string name = "GhostCoder.prompts." + file;
            using var stream = typeof(PromptTemplates).Assembly.GetManifestResourceStream(name)
                ?? throw new InvalidOperationException($"Embedded resource {name} is missing.");
            using var reader = new StreamReader(stream, Encoding.UTF8);
            // A Windows checkout may turn the files into CRLF; the prompt is always LF, without a final newline.
            return Regex.Replace(reader.ReadToEnd().Replace("\r\n", "\n"), @"\n+$", "");
        }
    }
}
