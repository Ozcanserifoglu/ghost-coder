using System;
using System.IO;
using System.Linq;
using GhostCoder.Core.Skins;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Tests
{
    /// <summary>The same checks as test/skins.test.js, for the Visual Studio side.</summary>
    [TestClass]
    public class SkinTests
    {
        private static readonly string BuiltIn = Path.Combine(AppContext.BaseDirectory, "shared", "skins");

        private static string TempDir()
        {
            string dir = Path.Combine(Path.GetTempPath(), "gc-skins-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            return dir;
        }

        [TestMethod]
        public void ListSkins_BuiltInFirst_UserFilesReplaceOrAdd_BadFilesSkippedOrRefused()
        {
            string home = TempDir();
            try
            {
                string dir = SkinLibrary.EnsureUserFolder(BuiltIn, Path.Combine(home, "skins"));
                StringAssert.Contains(File.ReadAllText(Path.Combine(dir, "README.md")), "# Ghost skins");

                var list = SkinLibrary.ListSkins(BuiltIn, dir);
                Assert.AreEqual("classic", (string?)list[0]["id"]);
                Assert.IsTrue(list.Count >= 5 && list.All(s => (bool)s["user"]! == false && s["text"] != null));

                File.WriteAllText(Path.Combine(dir, "mine.txt"), "---\nname: Mine\n---\n");
                File.WriteAllText(Path.Combine(dir, "TopHat.txt"), "---\nname: My top hat\n---\n");
                File.WriteAllText(Path.Combine(dir, "bad name!.txt"), "---\nname: x\n---\n");
                File.WriteAllText(Path.Combine(dir, "notes.md"), "not a skin");
                File.WriteAllText(Path.Combine(dir, "huge.txt"), new string('x', 9000));
                Directory.CreateDirectory(Path.Combine(dir, "folder.txt"));

                list = SkinLibrary.ListSkins(BuiltIn, dir);
                var ids = list.Select(s => (string)s["id"]!).ToList();
                CollectionAssert.DoesNotContain(ids, "bad name!");
                CollectionAssert.DoesNotContain(ids, "notes");
                CollectionAssert.DoesNotContain(ids, "folder");
                Assert.AreEqual(1, ids.Count(i => i.Equals("tophat", StringComparison.OrdinalIgnoreCase)));
                Assert.AreEqual("---\nname: My top hat\n---\n", (string?)list.First(s => ((string)s["id"]!).Equals("tophat", StringComparison.OrdinalIgnoreCase))["text"]);
                var mine = list.First(s => (string)s["id"]! == "mine");
                Assert.IsTrue((bool)mine["user"]!);
                StringAssert.Contains((string?)list.First(s => (string)s["id"]! == "huge")["error"], "larger than");
                Assert.IsTrue(ids.IndexOf("mine") > ids.IndexOf("classic"));
            }
            finally
            {
                Directory.Delete(home, true);
            }
        }

        [TestMethod]
        public void Settings_MergeKeys_DefaultSkin_UnreadableFileKeptAside()
        {
            string home = TempDir();
            string file = Path.Combine(home, "settings.json");
            try
            {
                Assert.AreEqual(0, SkinLibrary.ReadSettings(file).Count);
                Assert.AreEqual("classic", SkinLibrary.SelectedSkin(new JObject()));
                Assert.AreEqual("classic", SkinLibrary.SelectedSkin(new JObject { ["skin"] = "../../evil" }));
                Assert.AreEqual("classic", SkinLibrary.SelectedSkin(new JObject { ["skin"] = "crown\n" }));
                Assert.IsNull(SkinLibrary.SelectedTheme(new JObject()), "no theme: the panel uses its default");
                Assert.AreEqual("cyberpunk", SkinLibrary.SelectedTheme(new JObject { ["theme"] = "cyberpunk" }));
                Assert.IsNull(SkinLibrary.SelectedTheme(new JObject { ["theme"] = "<script>" }));
                Assert.IsNull(SkinLibrary.SelectedTheme(new JObject { ["theme"] = 3 }));

                SkinLibrary.WriteSetting("other", 1, file);
                SkinLibrary.WriteSetting("skin", "mine", file);
                var s = SkinLibrary.ReadSettings(file);
                Assert.AreEqual(1, (int)s["other"]!);
                Assert.AreEqual("mine", SkinLibrary.SelectedSkin(s));

                // A file the VS Code extension wrote reads the same.
                File.WriteAllText(file, "{\n  \"skin\": \"tophat\",\n  \"other\": 1\n}");
                Assert.AreEqual("tophat", SkinLibrary.SelectedSkin(SkinLibrary.ReadSettings(file)));

                File.WriteAllText(file, "{ broken");
                Assert.AreEqual(0, SkinLibrary.ReadSettings(file).Count);
                SkinLibrary.WriteSetting("skin", "crown", file);
                Assert.AreEqual("{ broken", File.ReadAllText(file + ".bad"));
                Assert.AreEqual("crown", SkinLibrary.SelectedSkin(SkinLibrary.ReadSettings(file)));
                Assert.AreEqual(0, Directory.GetFiles(home, "*.tmp").Length);
            }
            finally
            {
                Directory.Delete(home, true);
            }
        }
    }
}
