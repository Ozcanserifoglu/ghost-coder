using System;
using System.IO;

namespace GhostCoder.Core.Security
{
    public static class PathValidator
    {
        public static string Normalize(string path)
        {
            if (string.IsNullOrWhiteSpace(path)) return string.Empty;
            string full = Path.GetFullPath(path);
            return full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar).ToLowerInvariant();
        }

        public static bool IsSafePath(string rootPath, string relativeOrAbsolutePath, out string resolvedFullPath)
        {
            resolvedFullPath = string.Empty;
            if (string.IsNullOrWhiteSpace(rootPath) || string.IsNullOrWhiteSpace(relativeOrAbsolutePath))
            {
                return false;
            }

            try
            {
                string normRoot = Path.GetFullPath(rootPath).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string combined;

                if (Path.IsPathRooted(relativeOrAbsolutePath))
                {
                    combined = Path.GetFullPath(relativeOrAbsolutePath);
                }
                else
                {
                    // Clean relative path
                    string cleanRel = relativeOrAbsolutePath.Replace('/', Path.DirectorySeparatorChar)
                                                           .Replace('\\', Path.DirectorySeparatorChar);
                    if (cleanRel.StartsWith(Path.DirectorySeparatorChar.ToString()))
                    {
                        cleanRel = cleanRel.Substring(1);
                    }
                    combined = Path.GetFullPath(Path.Combine(normRoot, cleanRel));
                }

                // Check directory traversal
                if (!combined.Equals(normRoot, StringComparison.OrdinalIgnoreCase) &&
                    !combined.StartsWith(normRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }

                resolvedFullPath = combined;
                return true;
            }
            catch
            {
                return false;
            }
        }
    }
}
