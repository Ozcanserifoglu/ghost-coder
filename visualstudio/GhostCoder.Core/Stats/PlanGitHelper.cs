using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using GhostCoder.Core.Models;
using GhostCoder.Core.Security;
using GhostCoder.Core.Skins;

namespace GhostCoder.Core.Stats
{
    public sealed class PlanGitStatus
    {
        public bool IsGitRepo { get; set; }
        public List<string> TrackedChanged { get; } = new List<string>();
        public List<string> UntrackedCreated { get; } = new List<string>();
        public bool CanReset => TrackedChanged.Count > 0 || UntrackedCreated.Count > 0;
        public List<string> AllResettableFiles => TrackedChanged.Concat(UntrackedCreated).ToList();
    }

    /// <summary>
    /// Safe git inspection and scoped file reset for replaying recent plans ("Again").
    /// Mirrors src/git.js: no shell interpolation, strict PathValidator containment inside project root,
    /// and only touches files explicitly referenced by the plan.
    /// </summary>
    public static class PlanGitHelper
    {
        private const int GitTimeoutMs = 8000;

        public static async Task<PlanGitStatus> InspectStatusAsync(string root, Plan plan)
        {
            var result = new PlanGitStatus();
            if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root) || plan == null) return result;

            var allRel = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var created = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var step in plan.Steps)
            {
                string? rel = SafeRelPath(root, step.File);
                if (rel == null) continue;
                if (seen.Add(rel)) allRel.Add(rel);
                if (step.Kind == StepKind.CreateFile) created.Add(rel);
            }
            if (allRel.Count == 0) return result;

            var probe = await RunGitAsync(root, new[] { "rev-parse", "--is-inside-work-tree" }).ConfigureAwait(false);
            if (!probe.Ok || !string.Equals(probe.Stdout.Trim(), "true", StringComparison.OrdinalIgnoreCase))
            {
                return result;
            }
            result.IsGitRepo = true;

            var args = new List<string> { "status", "--porcelain", "-z", "--" };
            args.AddRange(allRel);
            var st = await RunGitAsync(root, args).ConfigureAwait(false);
            if (!st.Ok) return result;

            string[] tokens = st.Stdout.Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < tokens.Length; i++)
            {
                string entry = tokens[i];
                if (entry.Length < 4) continue;
                string xy = entry.Substring(0, 2);
                string file = entry.Substring(3).Replace('\\', '/');
                if (xy[0] == 'R' || xy[0] == 'C') i++; // skip original source path of rename/copy
                string? rel = SafeRelPath(root, file);
                if (rel == null) continue;
                if (xy == "??")
                {
                    if (created.Contains(rel)) result.UntrackedCreated.Add(rel);
                }
                else
                {
                    result.TrackedChanged.Add(rel);
                }
            }

            return result;
        }

        /// <summary>A new folder for the copies of one reset: ~/.ghost-coder/backups/&lt;time&gt;.</summary>
        public static string NewBackupDir() =>
            Path.Combine(SkinLibrary.Home(), "backups", DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH-mm-ss-fff'Z'", System.Globalization.CultureInfo.InvariantCulture));

        /// <summary>
        /// Reverts tracked files and removes untracked create_file files ONLY after explicit user confirmation. git can't
        /// tell the plan's changes from the ones the user made in the same files before it, so every file is copied to
        /// <paramref name="backupDir"/> first; without the copies nothing is reset.
        /// </summary>
        public static async Task<(bool Ok, string? Error, string? BackupDir)> ResetFilesAsync(string root, PlanGitStatus status, string? backupDir = null)
        {
            if (string.IsNullOrWhiteSpace(root) || status == null || !status.CanReset)
            {
                return (false, "Nothing to reset.", null);
            }

            var tracked = status.TrackedChanged.Select(f => SafeRelPath(root, f)).Where(f => f != null).Cast<string>().ToList();
            var untracked = status.UntrackedCreated.Select(f => SafeRelPath(root, f)).Where(f => f != null).Cast<string>().ToList();

            string backup = backupDir ?? NewBackupDir();
            try
            {
                foreach (string rel in tracked.Concat(untracked))
                {
                    if (!PathValidator.IsSafePath(root, rel, out string source) || !File.Exists(source)) continue; // deleted: git has it
                    string copy = Path.Combine(backup, rel.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(copy)!);
                    File.Copy(source, copy, true);
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return (false, $"the backup failed: {ex.Message}", null);
            }

            if (tracked.Count > 0)
            {
                var argsHead = new List<string> { "checkout", "HEAD", "--" };
                argsHead.AddRange(tracked);
                var res = await RunGitAsync(root, argsHead).ConfigureAwait(false);
                if (!res.Ok)
                {
                    var argsIdx = new List<string> { "checkout", "--" };
                    argsIdx.AddRange(tracked);
                    res = await RunGitAsync(root, argsIdx).ConfigureAwait(false);
                }
                if (!res.Ok)
                {
                    return (false, string.IsNullOrWhiteSpace(res.Stderr) ? "git checkout failed" : res.Stderr.Trim(), null);
                }
            }

            foreach (string rel in untracked)
            {
                if (!PathValidator.IsSafePath(root, rel, out string full)) continue;
                var info = new FileInfo(full);
                if (info.Exists && (info.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) == 0)
                {
                    File.Delete(full);
                }
            }

            return (true, null, backup);
        }

        public static string? SafeRelPath(string root, string? file)
        {
            if (string.IsNullOrWhiteSpace(root) || string.IsNullOrWhiteSpace(file)) return null;
            if (!PathValidator.IsSafePath(root, file!, out string resolved)) return null;
            string fullRoot = Path.GetFullPath(root).TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
            if (!resolved.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) return null;
            string rel = resolved.Substring(fullRoot.Length).Replace('\\', '/');
            return string.IsNullOrEmpty(rel) ? null : rel;
        }

        private static string QuoteArg(string arg)
        {
            if (string.IsNullOrEmpty(arg)) return "\"\"";
            if (arg.IndexOfAny(new[] { ' ', '\t', '"', '\n', '\r' }) < 0) return arg;
            var sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\')
                {
                    backslashes++;
                }
                else if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
                    sb.Append(c);
                }
            }
            if (backslashes > 0) sb.Append('\\', backslashes * 2);
            sb.Append('"');
            return sb.ToString();
        }

        private static Task<string> ReadOnOwnThread(StreamReader reader) =>
            Task.Factory.StartNew(reader.ReadToEnd, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);

        private static Task<(bool Ok, string Stdout, string Stderr)> RunGitAsync(string cwd, IEnumerable<string> args)
        {
            return Task.Run(() =>
            {
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = "git",
                        Arguments = string.Join(" ", args.Select(QuoteArg)),
                        WorkingDirectory = cwd,
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true,
                        StandardOutputEncoding = Encoding.UTF8,
                        StandardErrorEncoding = Encoding.UTF8,
                    };
                    using (var proc = Process.Start(psi))
                    {
                        if (proc == null) return (false, string.Empty, "Could not start git.");
                        // Threads of their own: ReadToEndAsync needs the thread pool, and while that is busy git's
                        // finished answer would look empty ("not a git repository").
                        var outTask = ReadOnOwnThread(proc.StandardOutput);
                        var errTask = ReadOnOwnThread(proc.StandardError);
                        if (!proc.WaitForExit(GitTimeoutMs))
                        {
                            try { proc.Kill(); } catch { }
                            return (false, string.Empty, "git timed out.");
                        }
                        if (!Task.WaitAll(new Task[] { outTask, errTask }, GitTimeoutMs)) return (false, string.Empty, "git's output did not end.");
                        return (proc.ExitCode == 0, outTask.Result, errTask.Result);
                    }
                }
                catch (Exception ex) when (ex is IOException || ex is System.ComponentModel.Win32Exception || ex is InvalidOperationException)
                {
                    return (false, string.Empty, ex.Message);
                }
            });
        }
    }
}
