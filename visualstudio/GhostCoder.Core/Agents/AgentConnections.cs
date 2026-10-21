using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.Core.Agents
{
    /// <summary>A problem the user should read (shown in the panel next to the agent).</summary>
    public class AgentConfigException : Exception
    {
        public AgentConfigException(string message) : base(message) { }
    }

    public enum AgentState
    {
        /// <summary>The agent does not seem to be installed.</summary>
        Missing,
        /// <summary>Installed, no ghost-coder server in its config.</summary>
        Off,
        /// <summary>Its ghost-coder server runs our bridge.</summary>
        Connected,
        /// <summary>It has a ghost-coder server that runs something else (an older path, the VS Code bridge, ...).</summary>
        Different,
    }

    public sealed class AgentStatus
    {
        public string Id { get; }
        public string Name { get; }
        public AgentState State { get; }
        /// <summary>The config file the connection lives in.</summary>
        public string File { get; }
        public string? Error { get; }

        public AgentStatus(string id, string name, AgentState state, string file, string? error = null)
        {
            Id = id;
            Name = name;
            State = state;
            File = file;
            Error = error;
        }

        /// <summary>One entry of the panel's "agents" message (shared/panel/PROTOCOL.md).</summary>
        public JObject ToJson()
        {
            var j = new JObject
            {
                ["id"] = Id,
                ["name"] = Name,
                ["state"] = State.ToString().ToLowerInvariant(),
                ["file"] = File,
            };
            if (Error != null) j["error"] = Error;
            return j;
        }
    }

    /// <summary>
    /// Adds or removes the "ghost-coder" MCP server (our bridge) in each agent's own config. Only that one entry is
    /// touched; the file is backed up first (&lt;file&gt;.ghost-coder.bak) and replaced atomically. Nothing here runs on
    /// its own: the panel's Connect / Disconnect buttons call it.
    ///
    /// Claude Code rewrites ~/.claude.json all the time, so it is changed through its own `claude mcp` command; the
    /// others are plain files. Cursor is left out: the Cursor extension keeps its own entry in ~/.cursor/mcp.json.
    /// </summary>
    public sealed class AgentConnections
    {
        public const string ServerName = "ghost-coder";
        private const string BackupSuffix = ".ghost-coder.bak";
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        private readonly string _home;
        private readonly string _bridgeExe;
        private readonly IAgentCli _cli;

        private sealed class Agent
        {
            public string Id = string.Empty;
            public string Name = string.Empty;
            public string File = string.Empty;
            public Func<bool> Installed = () => false;
            public bool UsesClaudeCli;
            public bool IsToml;
        }

        private readonly List<Agent> _agents;

        /// <param name="userHome">The user's home folder (agent configs live there).</param>
        /// <param name="bridgeExe">The installed bridge, see BridgeInstaller.ExePath.</param>
        public AgentConnections(string userHome, string bridgeExe, IAgentCli cli)
        {
            _home = userHome;
            _bridgeExe = bridgeExe;
            _cli = cli;
            string gemini = Path.Combine(userHome, ".gemini");
            _agents = new List<Agent>
            {
                new Agent
                {
                    Id = "claude", Name = "Claude Code", File = Path.Combine(userHome, ".claude.json"), UsesClaudeCli = true,
                    Installed = () => _cli.Find("claude") != null,
                },
                new Agent
                {
                    Id = "codex", Name = "Codex", File = Path.Combine(userHome, ".codex", "config.toml"), IsToml = true,
                    Installed = () => Directory.Exists(Path.Combine(userHome, ".codex")) || _cli.Find("codex") != null,
                },
                new Agent
                {
                    Id = "gemini", Name = "Gemini CLI", File = Path.Combine(gemini, "settings.json"),
                    // ~/.gemini also exists when only Antigravity is installed.
                    Installed = () => System.IO.File.Exists(Path.Combine(gemini, "settings.json")) || _cli.Find("gemini") != null,
                },
                new Agent
                {
                    Id = "antigravity", Name = "Antigravity", File = Path.Combine(gemini, "antigravity", "mcp_config.json"),
                    Installed = () => Directory.Exists(Path.Combine(gemini, "antigravity")),
                },
                new Agent
                {
                    // The Antigravity CLI (`agy`, Gemini CLI's successor) has its own list, apart from the IDE's.
                    Id = "agy", Name = "Antigravity CLI", File = Path.Combine(gemini, "config", "mcp_config.json"),
                    Installed = () => Directory.Exists(Path.Combine(gemini, "antigravity-cli")) || _cli.Find("agy") != null,
                },
            };
        }

        public IReadOnlyList<AgentStatus> List() => _agents.Select(Status).ToList();

        public AgentStatus Status(string id) => Status(Find(id));

        public AgentStatus Connect(string id)
        {
            var agent = Find(id);
            if (!agent.Installed()) throw new AgentConfigException($"{agent.Name} was not found on this computer.");
            if (!System.IO.File.Exists(_bridgeExe)) throw new AgentConfigException("The Ghost Coder bridge is not installed yet.");

            if (agent.UsesClaudeCli)
            {
                // `mcp add` refuses an existing name: remove ours first (fails harmlessly when there is none).
                string claude = ClaudeCli();
                if (Status(agent).State != AgentState.Off) RunClaude(claude, true, "mcp", "remove", "--scope", "user", ServerName);
                RunClaude(claude, false, "mcp", "add", "--scope", "user", ServerName, "--", _bridgeExe);
            }
            else
            {
                Edit(agent, text => agent.IsToml ? CodexToml.SetServer(text, _bridgeExe) : SetJsonServer(text, agent, _bridgeExe));
            }
            return Status(agent);
        }

        public AgentStatus Disconnect(string id)
        {
            var agent = Find(id);
            if (Status(agent).State == AgentState.Off) return Status(agent);

            if (agent.UsesClaudeCli) RunClaude(ClaudeCli(), false, "mcp", "remove", "--scope", "user", ServerName);
            else Edit(agent, text => agent.IsToml ? CodexToml.RemoveServer(text) : SetJsonServer(text, agent, null));
            return Status(agent);
        }

        private Agent Find(string id) =>
            _agents.FirstOrDefault(a => a.Id == id) ?? throw new AgentConfigException($"Unknown agent: {id}");

        private AgentStatus Status(Agent agent)
        {
            try
            {
                bool installed = agent.Installed();
                string? command = ReadCommand(agent, out bool present);
                if (!present) return new AgentStatus(agent.Id, agent.Name, installed ? AgentState.Off : AgentState.Missing, agent.File);
                bool ours = command != null && SamePath(command, _bridgeExe);
                return new AgentStatus(agent.Id, agent.Name, ours ? AgentState.Connected : AgentState.Different, agent.File);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is AgentConfigException)
            {
                return new AgentStatus(agent.Id, agent.Name, AgentState.Off, agent.File, ex.Message);
            }
        }

        private static bool SamePath(string a, string b)
        {
            try
            {
                return string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException)
            {
                return false;
            }
        }

        #region Config files

        /// <summary>The command of the ghost-coder server in the agent's config; present = the entry exists at all.</summary>
        private static string? ReadCommand(Agent agent, out bool present)
        {
            present = false;
            string? text = ReadShared(agent.File);
            if (text == null) return null;
            if (agent.IsToml) return CodexToml.ReadCommand(text, out present);

            var server = ParseJson(text, agent)?["mcpServers"]?[ServerName];
            present = server != null;
            return (server as JObject)?["command"]?.Type == JTokenType.String ? server!["command"]!.ToString() : null;
        }

        /// <summary>The file's text, or null if it does not exist. Opened so that the agent may write it meanwhile.</summary>
        private static string? ReadShared(string file)
        {
            if (!System.IO.File.Exists(file)) return null;
            using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var reader = new StreamReader(stream, Encoding.UTF8, true);
            return reader.ReadToEnd();
        }

        /// <summary>The config as a JSON object (empty file = empty object); refuses files it could not write back as they are.</summary>
        private static JObject? ParseJson(string text, Agent agent)
        {
            if (text.Trim().Length == 0) return new JObject();
            JToken root;
            try
            {
                root = JToken.Parse(text, new JsonLoadSettings
                {
                    CommentHandling = CommentHandling.Load,
                    DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error,
                });
            }
            catch (JsonException ex)
            {
                throw new AgentConfigException($"{Path.GetFileName(agent.File)} is not valid JSON ({ex.Message}). Fix it, then try again.");
            }
            if (!(root is JObject obj)) throw new AgentConfigException($"{Path.GetFileName(agent.File)} is not a JSON object.");
            if (HasComments(text))
            {
                // A JObject can't hold comments: writing it back would drop them.
                throw new AgentConfigException($"{Path.GetFileName(agent.File)} has comments, which Ghost Coder would lose. Add the server by hand.");
            }
            if (obj["mcpServers"] != null && !(obj["mcpServers"] is JObject))
            {
                throw new AgentConfigException($"\"mcpServers\" in {Path.GetFileName(agent.File)} is not an object.");
            }
            return obj;
        }

        private static bool HasComments(string text)
        {
            using var reader = new JsonTextReader(new StringReader(text));
            while (reader.Read())
            {
                if (reader.TokenType == JsonToken.Comment) return true;
            }
            return false;
        }

        /// <summary>The JSON config with our server set to <paramref name="command"/>, or removed when it is null.</summary>
        private static string SetJsonServer(string text, Agent agent, string? command)
        {
            var root = ParseJson(text, agent)!;
            var servers = root["mcpServers"] as JObject;
            if (command != null)
            {
                if (servers == null) root["mcpServers"] = servers = new JObject();
                servers[ServerName] = new JObject { ["command"] = command, ["args"] = new JArray() };
            }
            else
            {
                servers?.Remove(ServerName);
            }
            string newline = text.Contains("\r\n") ? "\r\n" : "\n";
            return root.ToString(Formatting.Indented).Replace("\r\n", "\n").Replace("\n", newline) + newline;
        }

        /// <summary>Read, change, back up the original, write a temp file, swap it in.</summary>
        private static void Edit(Agent agent, Func<string, string> change)
        {
            string? before = ReadShared(agent.File);
            string after = change(before ?? string.Empty);
            if (before != null && after == before) return;

            Directory.CreateDirectory(Path.GetDirectoryName(agent.File)!);
            if (before != null && before.Trim().Length > 0) System.IO.File.Copy(agent.File, agent.File + BackupSuffix, true);

            string tmp = $"{agent.File}.{Guid.NewGuid():N}.tmp";
            System.IO.File.WriteAllText(tmp, after, Utf8NoBom);
            try
            {
                if (System.IO.File.Exists(agent.File)) System.IO.File.Replace(tmp, agent.File, null);
                else System.IO.File.Move(tmp, agent.File);
            }
            finally
            {
                if (System.IO.File.Exists(tmp)) System.IO.File.Delete(tmp);
            }
        }

        #endregion

        #region Claude Code

        private string ClaudeCli() =>
            _cli.Find("claude") ?? throw new AgentConfigException("The claude command was not found. Is Claude Code installed?");

        /// <param name="mayFail">For the remove before an add: the add reports real problems.</param>
        private void RunClaude(string claude, bool mayFail, params string[] args)
        {
            var result = _cli.Run(claude, args);
            if (result.ExitCode == 0 || mayFail) return;
            string detail = result.Output.Length > 300 ? result.Output.Substring(0, 300) + "…" : result.Output;
            throw new AgentConfigException($"claude {string.Join(" ", args.Take(2))} failed: {detail}");
        }

        #endregion
    }
}
