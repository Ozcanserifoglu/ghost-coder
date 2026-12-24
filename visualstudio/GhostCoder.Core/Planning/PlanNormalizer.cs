using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using GhostCoder.Core.Models;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Planning
{
    /// <summary>
    /// Port of normalizePlan in src/llm.js; shared/testcases/normalize.json keeps the two identical.
    /// </summary>
    public static class PlanNormalizer
    {
        public static Plan Normalize(JObject raw)
        {
            if (raw == null) throw new ArgumentNullException(nameof(raw));

            var stepsToken = raw["steps"] as JArray;
            if (stepsToken == null || stepsToken.Count == 0)
            {
                throw new InvalidOperationException("The plan has no steps.");
            }

            var plan = new Plan
            {
                Task = raw["task"]?.ToString(),
                Summary = JsString(raw["summary"], string.Empty),
                ProjectRoot = raw["project_root"]?.ToString()
            };

            var validSteps = new List<PlanStep>();
            int idx = 0; // position among object steps (JS numbers untitled steps before dropping empty ones)

            foreach (var token in stepsToken)
            {
                // JS keeps anything typeof 'object', arrays included; an array becomes an empty step and is dropped below.
                if (token is not JObject && token is not JArray) continue;
                idx++;
                if (token is not JObject obj) continue;

                StepKind kind = WireNames.ParseStepKind(StringOrNull(obj["kind"]));
                string? anchor = kind == StepKind.Type ? StringOrNull(obj["anchor"]) : null;
                string? code = StringOrNull(obj["code"]);

                var step = new PlanStep
                {
                    Kind = kind,
                    File = kind == StepKind.Run ? null : TrimmedOrNull(obj["file"]),
                    Title = JsString(obj["title"], $"Step {idx}"),
                    Explanation = JsString(obj["explanation"], string.Empty),
                    Anchor = string.IsNullOrWhiteSpace(anchor) ? null : anchor,
                    Code = code == null ? string.Empty : CleanCode(code)
                };

                if (kind == StepKind.Run) step.Code = step.Code.Trim();

                if (step.Kind == StepKind.Type || step.Kind == StepKind.DeleteCode || step.Kind == StepKind.Run)
                {
                    if (string.IsNullOrWhiteSpace(step.Code)) continue;
                }
                else
                {
                    if (string.IsNullOrWhiteSpace(step.File)) continue;
                }

                validSteps.Add(step);
            }

            if (validSteps.Count == 0)
            {
                throw new InvalidOperationException("The plan has no valid steps.");
            }

            plan.Steps = validSteps;
            return plan;
        }

        public static string CleanCode(string code)
        {
            if (string.IsNullOrEmpty(code)) return string.Empty;
            string s = code.Replace("\r\n", "\n");
            s = Regex.Replace(s, @"^\n+", "");
            s = Regex.Replace(s, @"\s+$", "");
            return s;
        }

        private static string? StringOrNull(JToken? t) =>
            t != null && t.Type == JTokenType.String ? (string?)t : null;

        private static string? TrimmedOrNull(JToken? t)
        {
            string? s = StringOrNull(t)?.Trim();
            return string.IsNullOrEmpty(s) ? null : s;
        }

        /// <summary>JS <c>String(value || fallback)</c> for the values a plan can contain.</summary>
        private static string JsString(JToken? t, string fallback)
        {
            if (t == null) return fallback;
            switch (t.Type)
            {
                case JTokenType.Null:
                case JTokenType.Undefined:
                    return fallback;
                case JTokenType.String:
                    string s = (string)t!;
                    return s.Length == 0 ? fallback : s;
                case JTokenType.Boolean:
                    return (bool)t ? "true" : fallback;
                case JTokenType.Integer:
                case JTokenType.Float:
                    double d = (double)t;
                    return d == 0 || double.IsNaN(d) ? fallback : t.ToString();
                default:
                    return t.ToString();
            }
        }
    }
}
