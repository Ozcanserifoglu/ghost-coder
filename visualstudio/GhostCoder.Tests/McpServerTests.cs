using System.IO;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using GhostCoder.Core.Mcp;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    [TestClass]
    public class McpServerTests
    {
        [TestMethod]
        public async Task TestMcpServerProtocolAndTools()
        {
            using var server = new McpServer(name: "ghost-coder-test", version: "0.6.1");
            server.RegisterTool("ghost_coder_start", args =>
            {
                return Task.FromResult(new McpToolCallResult("Session started successfully!"));
            });
            server.RegisterTool("ghost_coder_status", args =>
            {
                return Task.FromResult(new McpToolCallResult("{\"state\":\"idle\"}"));
            });

            server.Start();
            Assert.IsTrue(server.IsRunning);

            using var http = new HttpClient();
            string endpoint = $"http://127.0.0.1:{server.Port}/mcp/{server.Token}";

            // 1. Wrong token / path should return 404
            var wrongRes = await http.PostAsync($"http://127.0.0.1:{server.Port}/mcp/wrong_token", new StringContent("{}", Encoding.UTF8, "application/json"));
            Assert.AreEqual(System.Net.HttpStatusCode.NotFound, wrongRes.StatusCode);

            // 2. Initialize
            var initReq = new JObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = 1,
                ["method"] = "initialize",
                ["params"] = new JObject { ["protocolVersion"] = "2025-03-26" }
            };
            var initRes = await http.PostAsync(endpoint, new StringContent(initReq.ToString(), Encoding.UTF8, "application/json"));
            Assert.AreEqual(System.Net.HttpStatusCode.OK, initRes.StatusCode);
            var initJson = JObject.Parse(await initRes.Content.ReadAsStringAsync());
            Assert.AreEqual("2025-03-26", initJson["result"]?["protocolVersion"]?.ToString());
            Assert.AreEqual("ghost-coder-test", initJson["result"]?["serverInfo"]?["name"]?.ToString());

            // 3. Tools list
            var toolsReq = new JObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = 2,
                ["method"] = "tools/list",
                ["params"] = new JObject()
            };
            var toolsRes = await http.PostAsync(endpoint, new StringContent(toolsReq.ToString(), Encoding.UTF8, "application/json"));
            Assert.AreEqual(System.Net.HttpStatusCode.OK, toolsRes.StatusCode);
            var toolsJson = JObject.Parse(await toolsRes.Content.ReadAsStringAsync());
            var toolsList = toolsJson["result"]?["tools"] as JArray;
            Assert.IsNotNull(toolsList);
            Assert.AreEqual(2, toolsList.Count);

            // 4. Tools call: ghost_coder_start
            var callReq = new JObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = 3,
                ["method"] = "tools/call",
                ["params"] = new JObject
                {
                    ["name"] = "ghost_coder_start",
                    ["arguments"] = new JObject { ["project_root"] = @"C:\Test" }
                }
            };
            var callRes = await http.PostAsync(endpoint, new StringContent(callReq.ToString(), Encoding.UTF8, "application/json"));
            Assert.AreEqual(System.Net.HttpStatusCode.OK, callRes.StatusCode);
            var callJson = JObject.Parse(await callRes.Content.ReadAsStringAsync());
            string outputText = callJson["result"]?["content"]?[0]?["text"]?.ToString() ?? "";
            Assert.AreEqual("Session started successfully!", outputText);
            Assert.AreEqual(false, callJson["result"]?["isError"]?.ToObject<bool>());

            server.Stop();
            Assert.IsFalse(server.IsRunning);
        }

        [TestMethod]
        public async Task TestMcpServerSecurity_RedactsTokenAndEnforcesBodyLimit()
        {
            using var server = new McpServer(name: "ghost-coder-sec", version: "0.13.0");
            var logs = new System.Collections.Generic.List<string>();
            server.LogMessage += msg => logs.Add(msg);
            server.Start();

            Assert.IsTrue(logs.Count > 0, "Server should emit a startup log");
            foreach (var line in logs)
            {
                Assert.IsFalse(line.Contains(server.Token), "MCP token must never be written to logs");
            }

            using var http = new HttpClient();
            string endpoint = $"http://127.0.0.1:{server.Port}/mcp/{server.Token}";

            var pingReq = new JObject { ["jsonrpc"] = "2.0", ["id"] = 1, ["method"] = "ping" };
            var pingRes = await http.PostAsync(endpoint, new StringContent(pingReq.ToString(), Encoding.UTF8, "application/json"));
            Assert.AreEqual(System.Net.HttpStatusCode.OK, pingRes.StatusCode);
            Assert.IsTrue(pingRes.Headers.TryGetValues("X-Content-Type-Options", out var nosniff));
            Assert.AreEqual("nosniff", System.Linq.Enumerable.First(nosniff));

            // > 5 MB body must be rejected with 413 RequestEntityTooLarge
            string huge = new string('a', 5 * 1024 * 1024 + 128);
            var hugeRes = await http.PostAsync(endpoint, new StringContent(huge, Encoding.UTF8, "application/json"));
            Assert.AreEqual(System.Net.HttpStatusCode.RequestEntityTooLarge, hugeRes.StatusCode);

            server.Stop();
        }
    }
}
