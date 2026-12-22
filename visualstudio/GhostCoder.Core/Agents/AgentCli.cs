using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;

namespace GhostCoder.Core.Agents
{
    public sealed class CliResult
    {
        public int ExitCode { get; }
        /// <summary>stdout and stderr.</summary>
        public string Output { get; }
        /// <summary>The answer alone: tools print warnings on stderr.</summary>
        public string StdOut { get; }

        public CliResult(int exitCode, string output, string? stdOut = null)
        {
            ExitCode = exitCode;
            Output = output;
            StdOut = stdOut ?? output;
        }
    }

    /// <summary>For a longer question than `claude mcp add`; null values mean the usual ones.</summary>
    public sealed class CliOptions
    {
        public string StdIn { get; set; } = string.Empty;
        public string? WorkingDirectory { get; set; }
        public TimeSpan? Timeout { get; set; }
        public int? MaxOutput { get; set; }
    }

    /// <summary>Runs an agent's own command line tool (e.g. `claude mcp add`). Replaceable in tests.</summary>
    public interface IAgentCli
    {
        /// <summary>Full path of the tool, or null when it is not installed.</summary>
        string? Find(string name);

        CliResult Run(string path, IReadOnlyList<string> args, CliOptions? options = null);
    }

    /// <summary>Windows: finds tools on PATH (plus the per-user install folders) and runs them without a shell.</summary>
    public sealed class ProcessAgentCli : IAgentCli
    {
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(30);
        private const int MaxOutput = 4000;
        private readonly string _userHome;

        public ProcessAgentCli(string userHome)
        {
            _userHome = userHome;
        }

        public string? Find(string name)
        {
            var dirs = (Environment.GetEnvironmentVariable("PATH") ?? string.Empty)
                .Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(d => d.Trim().Trim('"'))
                .Concat(new[]
                {
                    Path.Combine(_userHome, ".local", "bin"), // the native Claude Code installer's folder
                    Path.Combine(_userHome, "AppData", "Local", "agy", "bin"), // the Antigravity CLI installer's folder
                });
            foreach (string dir in dirs)
            {
                foreach (string ext in new[] { ".exe", ".cmd" })
                {
                    try
                    {
                        string candidate = Path.Combine(dir, name + ext);
                        if (File.Exists(candidate)) return candidate;
                    }
                    catch (ArgumentException)
                    {
                        // Malformed PATH entry.
                    }
                }
            }
            return null;
        }

        public CliResult Run(string path, IReadOnlyList<string> args, CliOptions? options = null)
        {
            TimeSpan timeout = options?.Timeout ?? Timeout;
            int maxOutput = options?.MaxOutput ?? MaxOutput;
            var psi = new ProcessStartInfo
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true, // closed right away (after the question, if there is one): the tool must never wait for an answer
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = options?.WorkingDirectory ?? _userHome,
            };

            if (path.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase))
            {
                // npm shims only run through cmd.exe, which re-parses the line: refuse anything it would interpret.
                var all = new[] { path }.Concat(args);
                if (all.Any(a => a.IndexOfAny(new[] { '&', '|', '<', '>', '^', '%', '!', '"', '\r', '\n' }) >= 0))
                {
                    throw new AgentConfigException($"Can't run {Path.GetFileName(path)} safely with this path. Run the command by hand.");
                }
                psi.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");
                psi.Arguments = "/d /s /c \"" + JoinArgs(all) + "\"";
            }
            else
            {
                psi.FileName = path;
                psi.Arguments = JoinArgs(args);
            }

            using var process = Process.Start(psi) ?? throw new AgentConfigException($"Could not start {Path.GetFileName(path)}.");
            var stdout = process.StandardOutput.ReadToEndAsync();
            var stderr = process.StandardError.ReadToEndAsync();
            try
            {
                // The bytes, because .NET Framework has no encoding setting for a process's input.
                byte[] input = new UTF8Encoding(false).GetBytes(options?.StdIn ?? string.Empty);
                process.StandardInput.BaseStream.Write(input, 0, input.Length);
                process.StandardInput.Close();
            }
            catch (IOException)
            {
                // It ended without reading: its exit code and output say why.
            }
            if (!process.WaitForExit((int)timeout.TotalMilliseconds))
            {
                KillTree(process);
                throw new AgentConfigException($"{Path.GetFileName(path)} did not finish in {timeout.TotalSeconds:0} seconds.");
            }
            process.WaitForExit(); // let the output readers finish
            string output = (stdout.Result + "\n" + stderr.Result).Trim();
            if (output.Length > maxOutput) output = output.Substring(0, maxOutput);
            string answer = stdout.Result.Length > maxOutput ? stdout.Result.Substring(0, maxOutput) : stdout.Result;
            return new CliResult(process.ExitCode, output, answer);
        }

        /// <summary>Ends the tool and what it started: behind an npm shim the tool itself is a child of cmd.exe.</summary>
        private static void KillTree(Process process)
        {
            try
            {
                using var taskkill = Process.Start(new ProcessStartInfo
                {
                    FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe"),
                    Arguments = $"/pid {process.Id} /t /f",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                });
                taskkill?.WaitForExit(5000);
                if (!process.HasExited) process.Kill();
            }
            catch (Exception ex) when (ex is InvalidOperationException || ex is System.ComponentModel.Win32Exception)
            {
                // It ended in the meantime.
            }
        }

        /// <summary>A command line that CommandLineToArgvW (and the C runtime) splits back into exactly these arguments.</summary>
        public static string JoinArgs(IEnumerable<string> args) => string.Join(" ", args.Select(QuoteArg));

        public static string QuoteArg(string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
            var sb = new StringBuilder("\"");
            int backslashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\')
                {
                    backslashes++;
                    continue;
                }
                // Backslashes are literal unless they precede a quote: then each one must be doubled.
                sb.Append('\\', c == '"' ? backslashes * 2 + 1 : backslashes);
                backslashes = 0;
                sb.Append(c);
            }
            sb.Append('\\', backslashes * 2); // before the closing quote
            return sb.Append('"').ToString();
        }
    }
}
