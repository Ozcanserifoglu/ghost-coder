using System.IO;
using GhostCoder.Core.Mcp;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    [TestClass]
    public class BridgeInstallerTests
    {
        private string _root = string.Empty;
        private string _source = string.Empty;
        private string _home = string.Empty;

        [TestInitialize]
        public void Setup()
        {
            _root = Path.Combine(Path.GetTempPath(), "gc-install-" + Guid.NewGuid().ToString("N"));
            _source = Path.Combine(_root, "vsix", "bridge");
            _home = Path.Combine(_root, "home");
            Directory.CreateDirectory(_source);
            File.WriteAllText(Path.Combine(_source, BridgeInstaller.ExeName), "exe v1");
            File.WriteAllText(Path.Combine(_source, "Newtonsoft.Json.dll"), "dll");
            File.WriteAllText(Path.Combine(_source, "GhostCoder.Bridge.pdb"), "symbols");
        }

        [TestCleanup]
        public void Cleanup()
        {
            try { Directory.Delete(_root, true); } catch (IOException) { }
        }

        private string Installed(string name) => File.ReadAllText(Path.Combine(_home, "bridge", name));

        [TestMethod]
        public void Install_CopiesOnlyWhatChanged_NoPdb()
        {
            CollectionAssert.AreEquivalent(new[] { BridgeInstaller.ExeName, "Newtonsoft.Json.dll" }, BridgeInstaller.Install(_source, _home).ToArray());
            Assert.AreEqual(Path.Combine(_home, "bridge", BridgeInstaller.ExeName), BridgeInstaller.ExePath(_home));
            Assert.AreEqual("exe v1", Installed(BridgeInstaller.ExeName));
            Assert.IsFalse(File.Exists(Path.Combine(_home, "bridge", "GhostCoder.Bridge.pdb")));

            Assert.AreEqual(0, BridgeInstaller.Install(_source, _home).Count, "same files: nothing rewritten");

            File.WriteAllText(Path.Combine(_source, BridgeInstaller.ExeName), "exe v2");
            CollectionAssert.AreEqual(new[] { BridgeInstaller.ExeName }, BridgeInstaller.Install(_source, _home).ToArray());
            Assert.AreEqual("exe v2", Installed(BridgeInstaller.ExeName));
            CollectionAssert.AreEquivalent(new[] { BridgeInstaller.ExeName, "Newtonsoft.Json.dll" },
                Directory.GetFiles(Path.Combine(_home, "bridge")).Select(Path.GetFileName).ToArray(), "no tmp/old files left");
        }

        [TestMethod]
        public void Install_WhileTheBridgeRuns_SwapsAndCleansUpLater()
        {
            // The real bridge, started from its installed place like an agent would (it waits on stdin).
            string exe = Path.Combine(_source, BridgeInstaller.ExeName);
            foreach (string f in Directory.GetFiles(Path.GetDirectoryName(BridgeTests.BridgeExe())!)) File.Copy(f, Path.Combine(_source, Path.GetFileName(f)), true);
            BridgeInstaller.Install(_source, _home);
            var running = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(BridgeInstaller.ExePath(_home))
            {
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                CreateNoWindow = true,
            })!;
            try
            {
                File.AppendAllText(exe, "v2"); // a newer build (trailing bytes are harmless in a PE file)
                BridgeInstaller.Install(_source, _home);
                CollectionAssert.AreEqual(File.ReadAllBytes(exe), File.ReadAllBytes(BridgeInstaller.ExePath(_home)), "new exe in place");
                Assert.AreEqual(1, Directory.GetFiles(Path.Combine(_home, "bridge"), "*.old").Length, "old copy kept while in use");
            }
            finally
            {
                running.Kill();
                running.WaitForExit();
                running.Dispose();
            }

            BridgeInstaller.Install(_source, _home);
            Assert.AreEqual(0, Directory.GetFiles(Path.Combine(_home, "bridge"), "*.old").Length, "cleaned up once free");
        }

        [TestMethod]
        public void WriteTools_SameAsSharedToolsJson()
        {
            BridgeInstaller.WriteTools(_home);
            string file = Path.Combine(_home, "tools.json");
            var written = JArray.Parse(File.ReadAllText(file));
            var shared = JArray.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "shared", "tools.json")));
            Assert.IsTrue(JToken.DeepEquals(shared, written));

            File.WriteAllText(file, "[]");
            BridgeInstaller.WriteTools(_home);
            Assert.IsTrue(JToken.DeepEquals(shared, JArray.Parse(File.ReadAllText(file))), "stale copy replaced");
            Assert.AreEqual(1, Directory.GetFiles(_home).Length, "no temp files left");
        }
    }
}
