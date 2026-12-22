using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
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
        public void PickVsix_picks_flavor_asset_and_its_digest()
        {
            var data = JObject.Parse(@"{
              ""assets"": [
                { ""name"": ""ghost-coder-0.2.0.vsix"", ""browser_download_url"": ""https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/ghost-coder-0.2.0.vsix"" },
                { ""name"": ""GhostCoder-VS2026-0.2.0.vsix"", ""digest"": ""sha256:" + new string('a', 64) + @""", ""browser_download_url"": ""https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/GhostCoder-VS2026-0.2.0.vsix"" }
              ]
            }");
            StringAssert.Contains(UpdateChecker.PickVsix(data, "vscode")!.Value.Url, "ghost-coder-0.2.0.vsix");
            Assert.IsNull(UpdateChecker.PickVsix(data, "vscode")!.Value.Sha256, "a release without a digest");
            var vs = UpdateChecker.PickVsix(data, "vs2026")!.Value;
            StringAssert.Contains(vs.Url, "GhostCoder-VS2026-0.2.0.vsix");
            Assert.AreEqual(new string('a', 64), vs.Sha256);
        }

        [TestMethod]
        public async Task DownloadVsix_refuses_a_missing_or_wrong_checksum()
        {
            const string url = "https://github.com/Ozcanserifoglu/ghost-coder/releases/download/v0.2.0/GhostCoder-VS2026-0.2.0.vsix";
            byte[] content = new byte[120];
            string sha = Convert.ToHexString(SHA256.HashData(content));
            using var http = new HttpClient(new FixedAnswer(content));

            await Assert.ThrowsExactlyAsync<InvalidOperationException>(() => UpdateChecker.DownloadVsixAsync(url, null, http));
            var wrong = await Assert.ThrowsExactlyAsync<InvalidOperationException>(() => UpdateChecker.DownloadVsixAsync(url, new string('0', 64), http));
            StringAssert.Contains(wrong.Message, "does not match");

            string file = await UpdateChecker.DownloadVsixAsync(url, sha.ToLowerInvariant(), http);
            Assert.AreEqual(120, new FileInfo(file).Length);
            File.Delete(file);
        }

        private sealed class FixedAnswer : HttpMessageHandler
        {
            private readonly byte[] _content;
            public FixedAnswer(byte[] content) { _content = content; }
            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
                Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(_content) });
        }
    }
}
