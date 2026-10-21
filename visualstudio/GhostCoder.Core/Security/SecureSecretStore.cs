using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace GhostCoder.Core.Security
{
    public static class SecureSecretStore
    {
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("GhostCoder_Secret_Entropy_v1");

        public static string Protect(string plainText)
        {
            if (string.IsNullOrEmpty(plainText)) return string.Empty;
            byte[] plainBytes = Encoding.UTF8.GetBytes(plainText);
            byte[] cipherBytes = ProtectedData.Protect(plainBytes, Entropy, DataProtectionScope.CurrentUser);
            return Convert.ToBase64String(cipherBytes);
        }

        public static string? Unprotect(string cipherText)
        {
            if (string.IsNullOrEmpty(cipherText)) return null;
            try
            {
                byte[] cipherBytes = Convert.FromBase64String(cipherText);
                byte[] plainBytes = ProtectedData.Unprotect(cipherBytes, Entropy, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(plainBytes);
            }
            catch
            {
                return null;
            }
        }
    }
}
