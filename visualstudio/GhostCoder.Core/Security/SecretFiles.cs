using System.Text.RegularExpressions;

namespace GhostCoder.Core.Security
{
    /// <summary>
    /// Files that usually hold passwords or keys, judged by the name only: their content doesn't go out with a plan
    /// request without asking. The same list as src/llm.js (shared/testcases/secret-files.json).
    /// </summary>
    public static class SecretFiles
    {
        private static readonly Regex Secret = new Regex(
            @"^\.env(\..+)?$|\.env$|^\.(npmrc|pypirc|netrc|git-credentials|pgpass|htpasswd)$|^_netrc$"
            + @"|^credentials(\.json)?$|^secrets\.(json|ya?ml|toml)$|^local\.settings\.json$|^service-account.*\.json$"
            + @"|\.(tfvars|pem|key|pfx|p12|jks|keystore|ppk|kdbx)$|^id_(rsa|dsa|ecdsa|ed25519)$|^kubeconfig$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private static readonly Regex EnvTemplate = new Regex(
            @"^\.env\.(example|sample|template|dist)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        public static bool IsSecret(string? path)
        {
            string p = path ?? string.Empty;
            string name = p.Substring(p.LastIndexOfAny(new[] { '/', '\\' }) + 1);
            return !EnvTemplate.IsMatch(name) && Secret.IsMatch(name);
        }
    }
}
