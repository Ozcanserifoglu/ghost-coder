using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Planning
{
    /// <summary>
    /// The models an API key can use (GET /v1/models), for the panel's model picker. The same rules as the VS Code
    /// extension's parseModels (src/llm.js), checked by shared/testcases/models.json.
    /// </summary>
    public static class ModelCatalog
    {
        /// <summary>The effort levels of the Messages API (output_config.effort), lowest first.</summary>
        public static readonly string[] Efforts = { "low", "medium", "high", "xhigh", "max" };

        private static bool Flag(JToken? t) => t?.Type == JTokenType.Boolean && (bool)t!;

        private static string? Text(JToken? t) => t?.Type == JTokenType.String ? (string?)t : null;

        /// <summary>
        /// The models of a models page: [{ id, name, efforts }], efforts = the effort levels the model supports (none:
        /// it takes no effort setting). Only Claude models, in the API's order (newest first).
        /// </summary>
        public static JArray Parse(JToken? body)
        {
            var models = new JArray();
            if (!(body is JObject obj) || !(obj["data"] is JArray data)) return models;
            var seen = new HashSet<string>();
            foreach (var m in data.OfType<JObject>())
            {
                string? id = Text(m["id"]);
                if (id == null || !id.StartsWith("claude-", StringComparison.Ordinal) || !seen.Add(id)) continue;
                string? name = Text(m["display_name"]);
                var efforts = new JArray();
                if (m["capabilities"]?["effort"] is JObject eff && Flag(eff["supported"]))
                {
                    foreach (string level in Efforts) if (Flag(eff[level]?["supported"])) efforts.Add(level);
                }
                models.Add(new JObject { ["id"] = id, ["name"] = string.IsNullOrEmpty(name) ? id : name, ["efforts"] = efforts });
            }
            return models;
        }

        /// <summary>The models this API key can use. Only the API's error message is reported, never the request (it carries the key).</summary>
        public static async Task<JArray> ListAsync(string apiKey, CancellationToken cancellationToken = default)
        {
            var models = new JArray();
            string after = string.Empty;
            for (int page = 0; page < 5; page++) // one page of 1000 holds them all; the loop only guards against a long list
            {
                string url = "https://api.anthropic.com/v1/models?limit=1000" + (after.Length > 0 ? "&after_id=" + Uri.EscapeDataString(after) : string.Empty);
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                request.Headers.Add("x-api-key", apiKey);
                request.Headers.Add("anthropic-version", "2023-06-01");
                using var response = await LlmClient.Http.SendAsync(request, cancellationToken).ConfigureAwait(false);
                string text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    string message = text;
                    try { message = JObject.Parse(text)["error"]?["message"]?.ToString() ?? text; }
                    catch (JsonException) { }
                    throw new InvalidOperationException($"Anthropic API error ({(int)response.StatusCode}): {message}");
                }
                var body = JObject.Parse(text);
                foreach (var m in Parse(body)) models.Add(m);
                if (!Flag(body["has_more"]) || Text(body["last_id"]) is not string last) break;
                after = last;
            }
            return models;
        }
    }
}
