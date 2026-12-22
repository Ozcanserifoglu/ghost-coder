using System;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Updates
{
    /// <summary>Ask GitHub Releases whether a newer Ghost Coder build exists, and download its VSIX.</summary>
    public static class UpdateChecker
    {
        public const string ReleasesApi = "https://api.github.com/repos/Ozcanserifoglu/ghost-coder/releases/latest";
        public const string ReleasesPage = "https://github.com/Ozcanserifoglu/ghost-coder/releases/latest";

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromMinutes(2) };

        static UpdateChecker()
        {
            Http.DefaultRequestHeaders.UserAgent.ParseAdd("ghost-coder");
            Http.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        }

        public static string? NormalizeVersion(string? version)
        {
            if (string.IsNullOrWhiteSpace(version)) return null;
            string s = version!.Trim();
            if (s.Length > 0 && (s[0] == 'v' || s[0] == 'V')) s = s.Substring(1);
            if (s.Length == 0) return null;
            foreach (char c in s)
            {
                if (!(char.IsDigit(c) || c == '.')) return null;
            }
            if (s[0] == '.' || s[s.Length - 1] == '.' || s.Contains("..")) return null;
            return s;
        }

        public static int CompareVersions(string a, string b)
        {
            string[] pa = a.Split('.');
            string[] pb = b.Split('.');
            int n = Math.Max(pa.Length, pb.Length);
            for (int i = 0; i < n; i++)
            {
                int da = i < pa.Length && int.TryParse(pa[i], out int xa) ? xa : 0;
                int db = i < pb.Length && int.TryParse(pb[i], out int xb) ? xb : 0;
                if (da != db) return da < db ? -1 : 1;
            }
            return 0;
        }

        public static bool IsReleaseUrl(string? url)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var u)) return false;
            return u.Scheme == Uri.UriSchemeHttps
                && u.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase)
                && u.AbsolutePath.StartsWith("/Ozcanserifoglu/ghost-coder/", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsAssetUrl(string? url)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var u)) return false;
            return u.Scheme == Uri.UriSchemeHttps
                && u.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase)
                && u.AbsolutePath.StartsWith("/Ozcanserifoglu/ghost-coder/releases/download/", StringComparison.OrdinalIgnoreCase)
                && u.AbsolutePath.EndsWith(".vsix", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>The VSIX of a release for this editor, with the SHA-256 GitHub computed at the upload (null: none given).</summary>
        public static (string Url, string? Sha256)? PickVsix(JObject data, string flavor = "vs2026")
        {
            var assets = data["assets"] as JArray;
            if (assets == null) return null;
            foreach (var token in assets)
            {
                if (token is not JObject a) continue;
                string name = a["name"]?.ToString() ?? string.Empty;
                string? download = a["browser_download_url"]?.ToString();
                if (name.Length == 0 || !IsAssetUrl(download)) continue;
                string digest = a["digest"]?.ToString() ?? string.Empty;
                string? sha256 = digest.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase) && digest.Length == 71 ? digest.Substring(7) : null;
                if (flavor == "vs2026")
                {
                    if (name.IndexOf("VS2026", StringComparison.OrdinalIgnoreCase) >= 0) return (download!, sha256);
                }
                else if (name.StartsWith("ghost-coder-", StringComparison.OrdinalIgnoreCase)
                    && name.EndsWith(".vsix", StringComparison.OrdinalIgnoreCase)
                    && name.IndexOf("VS2026", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    return (download!, sha256);
                }
            }
            return null;
        }

        /// <summary>Result posted to the panel as type "update".</summary>
        public sealed class Result
        {
            public string Status { get; set; } = "error";
            public string? Current { get; set; }
            public string? Latest { get; set; }
            public string? Url { get; set; }
            public string? VsixUrl { get; set; }
            public string? Sha256 { get; set; }
            /// <summary>There is a newer version and its file can be checked after the download.</summary>
            public bool CanInstall => Status == "available" && !string.IsNullOrEmpty(VsixUrl) && !string.IsNullOrEmpty(Sha256);
            public string? Message { get; set; }
        }

        public static async Task<Result> CheckAsync(string? currentVersion, HttpClient? http = null, string flavor = "vs2026", CancellationToken cancellationToken = default)
        {
            string? current = NormalizeVersion(currentVersion);
            if (current == null)
                return new Result { Status = "error", Current = currentVersion, Message = "Unknown installed version" };

            try
            {
                HttpClient client = http ?? Http;
                using var response = await client.GetAsync(ReleasesApi, cancellationToken).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                    return new Result { Status = "error", Current = current, Message = $"GitHub returned {(int)response.StatusCode}" };

                string body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                var data = JObject.Parse(body);
                string? latest = NormalizeVersion(data["tag_name"]?.ToString() ?? data["name"]?.ToString());
                if (latest == null)
                    return new Result { Status = "error", Current = current, Message = "No release tag found" };

                string? html = data["html_url"]?.ToString();
                string url = IsReleaseUrl(html) ? html! : ReleasesPage;
                var vsix = PickVsix(data, flavor);
                return new Result
                {
                    Status = CompareVersions(latest, current) > 0 ? "available" : "latest",
                    Current = current,
                    Latest = latest,
                    Url = url,
                    VsixUrl = vsix?.Url,
                    Sha256 = vsix?.Sha256,
                };
            }
            catch (Exception ex) when (ex is HttpRequestException || ex is TaskCanceledException || ex is Newtonsoft.Json.JsonException || ex is FormatException)
            {
                return new Result { Status = "error", Current = current, Message = ex.Message };
            }
        }

        /// <summary>Download the VSIX to a temp file, only if it is the file GitHub lists (SHA-256), and return its path.</summary>
        public static async Task<string> DownloadVsixAsync(string vsixUrl, string? sha256, HttpClient? http = null, CancellationToken cancellationToken = default)
        {
            if (!IsAssetUrl(vsixUrl)) throw new InvalidOperationException("Refusing to download from an unexpected URL");
            if (string.IsNullOrEmpty(sha256)) throw new InvalidOperationException("The release has no checksum for this file, install it from the release page");
            HttpClient client = http ?? Http;
            using var response = await client.GetAsync(vsixUrl, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            string dest = Path.Combine(Path.GetTempPath(), $"GhostCoder-update-{DateTime.UtcNow.Ticks}.vsix");
            using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
            using (var output = File.Create(dest))
            {
                await input.CopyToAsync(output, 81920, cancellationToken).ConfigureAwait(false);
            }
            string actual;
            using (var file = File.OpenRead(dest))
            using (var hash = SHA256.Create())
            {
                actual = BitConverter.ToString(hash.ComputeHash(file)).Replace("-", string.Empty);
            }
            if (!actual.Equals(sha256, StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(dest); } catch (IOException) { /* only a temp file; it is never opened */ }
                throw new InvalidOperationException("The downloaded file does not match the checksum of the release");
            }
            return dest;
        }
    }
}
