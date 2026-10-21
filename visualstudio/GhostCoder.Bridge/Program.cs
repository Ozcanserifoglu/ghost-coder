using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Bridge
{
    /// <summary>MCP stdio transport: one JSON-RPC message per line, UTF-8 both ways.</summary>
    internal static class Program
    {
        private static readonly object WriteLock = new object();
        private static TextWriter _out = TextWriter.Null;

        private static int Main()
        {
            // Console streams default to the OEM code page on .NET Framework; MCP is UTF-8 without a BOM.
            var utf8 = new UTF8Encoding(false);
            _out = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true, NewLine = "\n" };
            var input = new StreamReader(Console.OpenStandardInput(), utf8);
            var bridge = new Bridge(Bridge.DefaultHome());
            var inFlight = new List<Task>();

            string? line;
            while ((line = input.ReadLine()) != null)
            {
                line = line.Trim();
                if (line.Length == 0) continue;

                JToken msg;
                try
                {
                    msg = JToken.Parse(line);
                }
                catch (JsonException)
                {
                    Write(new JObject
                    {
                        ["jsonrpc"] = "2.0",
                        ["id"] = null,
                        ["error"] = new JObject { ["code"] = -32700, ["message"] = "Parse error" },
                    });
                    continue;
                }

                // Like the JS bridge: messages are handled concurrently (a ping must not wait for a tool call).
                inFlight.RemoveAll(t => t.IsCompleted);
                inFlight.Add(Task.Run(() => HandleLineAsync(bridge, msg)));
            }

            // stdin closed: still answer what was asked (a client may write its requests and close stdin).
            // Bounded by the HTTP timeout; HandleLineAsync never throws.
            Task.WaitAll(inFlight.ToArray(), TimeSpan.FromSeconds(70));
            return 0;
        }

        private static async Task HandleLineAsync(Bridge bridge, JToken msg)
        {
            try
            {
                if (msg is JArray batch)
                {
                    var replies = new JArray();
                    var pending = new Task<JObject?>[batch.Count];
                    for (int i = 0; i < batch.Count; i++) pending[i] = bridge.HandleAsync(batch[i] as JObject);
                    foreach (var reply in await Task.WhenAll(pending))
                    {
                        if (reply != null) replies.Add(reply);
                    }
                    if (replies.Count > 0) Write(replies);
                }
                else
                {
                    var reply = await bridge.HandleAsync(msg as JObject);
                    if (reply != null) Write(reply);
                }
            }
            catch (Exception ex)
            {
                // HandleAsync turns failures into JSON-RPC answers; this is a bug, keep the bridge alive.
                Console.Error.WriteLine($"ghost-coder bridge: {ex}");
            }
        }

        private static void Write(JToken reply)
        {
            string text = reply.ToString(Formatting.None);
            lock (WriteLock) _out.WriteLine(text);
        }
    }
}
