using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;

namespace GhostCoder.Core.Stats
{
    public sealed class RecordResult
    {
        public RecordResult(StatsData data, string? movedAside)
        {
            Data = data;
            MovedAside = movedAside;
        }

        public StatsData Data { get; }

        /// <summary>Where an unreadable stats file was moved before a new one was started, or null.</summary>
        public string? MovedAside { get; }
    }

    /// <summary>
    /// ~/.ghost-coder/stats.json, shared with the VS Code extension (src/stats.js), which uses the same
    /// lock file and the same write-to-temp-then-rename, so several windows of both editors can write it.
    /// </summary>
    public static class StatsFile
    {
        private const int LockStaleMs = 10 * 1000;
        private const int LockWaitMs = 3000;
        private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

        public static string DefaultPath()
        {
            string home = Environment.GetEnvironmentVariable("GHOST_CODER_HOME")
                ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ghost-coder");
            return Path.Combine(home, "stats.json");
        }

        public static StatsData Load(string file)
        {
            if (!File.Exists(file)) return new StatsData();
            return StatsStore.Parse(File.ReadAllText(file, Encoding.UTF8));
        }

        /// <summary>
        /// Adds a finished/stopped session to today's record. An unreadable file is moved aside
        /// (stats.json.corrupt-&lt;time&gt;) and a new one started; a file from a newer version is left
        /// alone (throws <see cref="StatsFileException"/>).
        /// </summary>
        public static async Task<RecordResult> RecordSessionAsync(SessionSummary summary, string? file = null, DateTime? now = null)
        {
            string path = file ?? DefaultPath();
            DateTime local = now ?? DateTime.Now;
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);

            using (await AcquireLockAsync(path + ".lock").ConfigureAwait(false))
            {
                StatsData data;
                string? movedAside = null;
                try
                {
                    data = Load(path);
                }
                catch (StatsFileException ex) when (!ex.NewerVersion)
                {
                    movedAside = $"{path}.corrupt-{new DateTimeOffset(local).ToUnixTimeMilliseconds()}";
                    File.Move(path, movedAside);
                    data = new StatsData();
                }

                string today = StatsStore.LocalDay(local);
                StatsStore.Prune(StatsStore.AddSession(data, today, summary), today);

                string tmp = $"{path}.{Guid.NewGuid():N}.tmp";
                File.WriteAllText(tmp, StatsStore.ToJson(data).ToString(Formatting.Indented), Utf8NoBom);
                await ReplaceAsync(tmp, path).ConfigureAwait(false);
                return new RecordResult(data, movedAside);
            }
        }

        internal static async Task<IDisposable> AcquireLockAsync(string lockPath)
        {
            DateTime until = DateTime.UtcNow.AddMilliseconds(LockWaitMs);
            while (true)
            {
                try
                {
                    new FileStream(lockPath, FileMode.CreateNew, FileAccess.Write, FileShare.None).Dispose();
                    return new LockRelease(lockPath);
                }
                catch (IOException)
                {
                    try
                    {
                        // A writer that crashed leaves its lock behind. (It may also have just been released.)
                        if (File.Exists(lockPath) && (DateTime.UtcNow - File.GetLastWriteTimeUtc(lockPath)).TotalMilliseconds > LockStaleMs) File.Delete(lockPath);
                    }
                    catch (IOException) { /* taken over by someone else meanwhile */ }
                    catch (UnauthorizedAccessException) { /* same */ }

                    if (DateTime.UtcNow > until) throw new IOException("The stats file is locked by another window.");
                    await Task.Delay(50).ConfigureAwait(false);
                }
            }
        }

        // A reader outside the lock may have the file open for a moment, so retry briefly.
        internal static async Task ReplaceAsync(string tmp, string path)
        {
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    if (File.Exists(path)) File.Replace(tmp, path, null);
                    else File.Move(tmp, path);
                    return;
                }
                catch (IOException) when (attempt < 5)
                {
                    await Task.Delay(50).ConfigureAwait(false);
                }
                catch
                {
                    try { File.Delete(tmp); } catch (IOException) { }
                    throw;
                }
            }
        }

        private sealed class LockRelease : IDisposable
        {
            private readonly string _path;

            public LockRelease(string path) => _path = path;

            public void Dispose()
            {
                try { File.Delete(_path); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
    }
}
