using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Skins
{
    /// <summary>
    /// Ghost's skins and the settings shared by every editor (~/.ghost-coder/settings.json). Port of src/skins.js:
    /// the host only lists the files, the panel parses them (shared/panel/ghost.js), so the format has one parser.
    /// </summary>
    public static class SkinLibrary
    {
        public const string DefaultSkin = "classic";
        public const int MaxBytes = 8192;
        public const int MaxFiles = 60;

        // [a-z0-9] and \z, not \w / $: .NET's \w takes any Unicode letter and $ also matches before a final newline.
        private static readonly Regex Id = new Regex(@"^[A-Za-z0-9_-]{1,40}\z");
        private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

        public static bool IsValidId(string? id) => id != null && Id.IsMatch(id);

        public static string Home() =>
            Environment.GetEnvironmentVariable("GHOST_CODER_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ghost-coder");

        public static string UserSkinsDir() => Path.Combine(Home(), "skins");

        public static string SettingsFile() => Path.Combine(Home(), "settings.json");

        /// <summary>Skin files of one folder: {id, text} or {id, error}; plain files only, at most <see cref="MaxFiles"/>.</summary>
        private static List<JObject> ReadFolder(string dir, bool user)
        {
            var result = new List<JObject>();
            if (!Directory.Exists(dir)) return result;
            var names = Directory.GetFiles(dir, "*.txt").Select(f => Path.GetFileName(f)).OrderBy(n => n, StringComparer.Ordinal);
            foreach (string name in names)
            {
                string id = name.Substring(0, name.Length - 4);
                if (!IsValidId(id) || !name.EndsWith(".txt", StringComparison.OrdinalIgnoreCase)) continue;
                if (result.Count >= MaxFiles) break;
                var info = new FileInfo(Path.Combine(dir, name));
                if (!info.Exists || (info.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0) continue; // no links
                var entry = new JObject { ["id"] = id };
                if (info.Length > MaxBytes) entry["error"] = $"larger than {MaxBytes} bytes";
                else entry["text"] = File.ReadAllText(info.FullName, Encoding.UTF8);
                entry["user"] = user;
                result.Add(entry);
            }
            return result;
        }

        /// <summary>Built-in skins (classic first) and the user's own; a user file with a built-in id replaces it.</summary>
        public static JArray ListSkins(string builtInDir, string userDir)
        {
            var builtIn = ReadFolder(builtInDir, false)
                .OrderBy(s => (string)s["id"]! == DefaultSkin ? 0 : 1)
                .ThenBy(s => (string)s["id"]!, StringComparer.OrdinalIgnoreCase)
                .ToList();
            var byId = builtIn.ToDictionary(s => ((string)s["id"]!).ToLowerInvariant());
            var order = builtIn.Select(s => ((string)s["id"]!).ToLowerInvariant()).ToList();
            foreach (var s in ReadFolder(userDir, true))
            {
                string key = ((string)s["id"]!).ToLowerInvariant();
                if (!byId.ContainsKey(key)) order.Add(key);
                byId[key] = s;
            }
            return new JArray(order.Select(k => byId[k]));
        }

        /// <summary>The settings object; a missing or unreadable file reads as empty.</summary>
        public static JObject ReadSettings(string? file = null)
        {
            try
            {
                return JToken.Parse(File.ReadAllText(file ?? SettingsFile(), Encoding.UTF8)) as JObject ?? new JObject();
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is JsonException)
            {
                return new JObject();
            }
        }

        /// <summary>Sets one key, keeping the others. An unreadable file is kept as settings.json.bad first.</summary>
        public static void WriteSetting(string key, JToken value, string? file = null)
        {
            string path = file ?? SettingsFile();
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            var current = new JObject();
            if (File.Exists(path))
            {
                string raw = File.ReadAllText(path, Encoding.UTF8);
                try
                {
                    current = JToken.Parse(raw) as JObject ?? throw new JsonReaderException("not an object");
                }
                catch (JsonException)
                {
                    File.WriteAllText(path + ".bad", raw, Utf8NoBom);
                    current = new JObject();
                }
            }
            current[key] = value;
            string tmp = $"{path}.{Guid.NewGuid():N}.tmp";
            File.WriteAllText(tmp, current.ToString(Formatting.Indented), Utf8NoBom);
            if (File.Exists(path)) File.Replace(tmp, path, null);
            else File.Move(tmp, path);
        }

        /// <summary>The selected skin id (the default if missing or not a valid id).</summary>
        public static string SelectedSkin(JObject settings)
        {
            string? id = settings["skin"]?.Type == JTokenType.String ? (string?)settings["skin"] : null;
            return IsValidId(id) ? id! : DefaultSkin;
        }

        /// <summary>The panel's colour theme id, or null (missing or not a valid id): the panel picks its default.</summary>
        public static string? SelectedTheme(JObject settings)
        {
            string? id = settings["theme"]?.Type == JTokenType.String ? (string?)settings["theme"] : null;
            return IsValidId(id) ? id : null;
        }

        /// <summary>The hero's background scene (sky) id, or null (missing or not a valid id): theme default.</summary>
        public static string? SelectedSky(JObject settings)
        {
            string? id = settings["sky"]?.Type == JTokenType.String ? (string?)settings["sky"] : null;
            return IsValidId(id) ? id : null;
        }

        /// <summary>The panel UI language ("en" or "tr"), defaulting to "en".</summary>
        public static string SelectedLang(JObject settings)
        {
            string? id = settings["lang"]?.Type == JTokenType.String ? (string?)settings["lang"] : null;
            return id == "tr" || id == "en" ? id! : "en";
        }

        /// <summary>Creates the user's skins folder with the README (from the built-in folder) the first time.</summary>
        public static string EnsureUserFolder(string builtInDir, string? dir = null)
        {
            string path = dir ?? UserSkinsDir();
            Directory.CreateDirectory(path);
            string readme = Path.Combine(path, "README.md");
            string source = Path.Combine(builtInDir, "README.md");
            if (!File.Exists(readme) && File.Exists(source)) File.Copy(source, readme);
            return path;
        }
    }
}
