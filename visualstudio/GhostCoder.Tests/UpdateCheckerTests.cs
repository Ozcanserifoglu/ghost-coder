using GhostCoder.Core.Updates;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    [TestClass]
    public class UpdateCheckerTests
    {
        [TestMethod]
        public void NormalizeVersion_strips_v_and_rejects_junk()
        {
            Assert.AreEqual("1.2.3", UpdateChecker.NormalizeVersion("v1.2.3"));
            Assert.AreEqual("1.2", UpdateChecker.NormalizeVersion("1.2"));
            Assert.IsNull(UpdateChecker.NormalizeVersion("nope"));
            Assert.IsNull(UpdateChecker.NormalizeVersion(""));
        }

        [TestMethod]
        public void CompareVersions_orders_semver_parts()
        {
            Assert.AreEqual(0, UpdateChecker.CompareVersions("1.2.3", "1.2.3"));
            Assert.AreEqual(1, UpdateChecker.CompareVersions("1.3.0", "1.2.9"));
            Assert.AreEqual(-1, UpdateChecker.CompareVersions("1.2", "1.2.1"));
        }

        [TestMethod]
        public void IsReleaseUrl_allows_only_our_https_github_pages()
        {
            Assert.IsTrue(UpdateChecker.IsReleaseUrl("https://github.com/Ozcanserifoglu/ghost-coder/releases/tag/v1.0.0"));
            Assert.IsFalse(UpdateChecker.IsReleaseUrl("https://evil.example/Ozcanserifoglu/ghost-coder/releases"));
            Assert.IsFalse(UpdateChecker.IsReleaseUrl("http://github.com/Ozcanserifoglu/ghost-coder/releases"));
        }

        [TestMethod]
        public void PickVsixUrl_picks_flavor_asset()
        {
            var data = JObject.Parse(@"{
              ""assets"": [
                { ""name"": ""ghost-coder-0.2.0.vsix"", ""browser_download_url"": ""https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/ghost-coder-0.2.0.vsix"" },
                { ""name"": ""GhostCoder-VS2026-0.2.0.vsix"", ""browser_download_url"": ""https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/GhostCoder-VS2026-0.2.0.vsix"" }
              ]
            }");
            StringAssert.Contains(UpdateChecker.PickVsixUrl(data, "vscode"), "ghost-coder-0.2.0.vsix");
            StringAssert.Contains(UpdateChecker.PickVsixUrl(data, "vs2026"), "GhostCoder-VS2026-0.2.0.vsix");
        }
    }
}
