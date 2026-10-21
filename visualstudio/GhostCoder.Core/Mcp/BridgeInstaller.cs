using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;

namespace GhostCoder.Core.Mcp
{
    /// <summary>
    /// Puts the agent bridge (GhostCoder.Bridge.exe + its DLLs) and the tool definitions where agent configs can point
    /// at them: ~/.ghost-coder/bridge/ and ~/.ghost-coder/tools.json. The VSIX folder changes with every version, so
    /// agent configs must not name it. Mirrors ensureBridge in src/agent.js, which installs the JS bridge the same way.
    /// </summary>
    public static class BridgeInstaller
    {
        public const string ExeName = "GhostCoder.Bridge.exe";
        private const string OldSuffix = ".old";

        /// <summary>Where agent configs point: &lt;home&gt;\bridge\GhostCoder.Bridge.exe.</summary>
        public static string ExePath(string home) => Path.Combine(home, "bridge", ExeName);

        /// <summary>
        /// Copies every file of <paramref name="sourceDir"/> (not .pdb) into &lt;home&gt;\bridge, skipping files that are
        /// already identical. An agent may be running the bridge right now: Windows lets a running exe be renamed but
        /// not overwritten, so a changed file is swapped in with File.Replace and the old copy is left as *.old,
        /// deleted on a later call once nothing uses it. Returns the names of the files that were written.
        /// </summary>
        public static IReadOnlyList<string> Install(string sourceDir, string home)
        {
            string target = Path.Combine(home, "bridge");
            Directory.CreateDirectory(target);

            foreach (string old in Directory.GetFiles(target, "*" + OldSuffix))
            {
                TryDelete(old); // still in use: next time
            }

            var written = new List<string>();
            foreach (string source in Directory.GetFiles(sourceDir).Where(f => !f.EndsWith(".pdb", StringComparison.OrdinalIgnoreCase)))
            {
                string name = Path.GetFileName(source);
                string dest = Path.Combine(target, name);
                byte[] bytes = File.ReadAllBytes(source);
                if (File.Exists(dest) && SameBytes(File.ReadAllBytes(dest), bytes)) continue;

                string tmp = $"{dest}.{Guid.NewGuid():N}.tmp"; // unique: two VS instances may install at once
                File.WriteAllBytes(tmp, bytes);
                try
                {
                    if (File.Exists(dest)) File.Replace(tmp, dest, $"{dest}.{Guid.NewGuid():N}{OldSuffix}");
                    else File.Move(tmp, dest);
                }
                finally
                {
                    TryDelete(tmp);
                }
                written.Add(name);
            }

            foreach (string old in Directory.GetFiles(target, "*" + OldSuffix))
            {
                TryDelete(old);
            }
            return written;
        }

        /// <summary>
        /// Writes &lt;home&gt;\tools.json (what a bridge answers to tools/list while no editor is open), atomically,
        /// in the same compact form as the VS Code extension.
        /// </summary>
        public static void WriteTools(string home)
        {
            Directory.CreateDirectory(home);
            string file = Path.Combine(home, "tools.json");
            string json = McpServer.GetToolDefinitions().ToString(Formatting.None);
            if (File.Exists(file) && File.ReadAllText(file, Encoding.UTF8) == json) return;

            string tmp = $"{file}.{Guid.NewGuid():N}.tmp";
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            try
            {
                if (File.Exists(file)) File.Replace(tmp, file, null);
                else File.Move(tmp, file);
            }
            finally
            {
                TryDelete(tmp);
            }
        }

        private static bool SameBytes(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++)
            {
                if (a[i] != b[i]) return false;
            }
            return true;
        }

        private static void TryDelete(string path)
        {
            try
            {
                if (File.Exists(path)) File.Delete(path);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                // In use; a later call cleans it up.
            }
        }
    }
}
