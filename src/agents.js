'use strict';

// "Connect agents" (panel settings, Agents tab): adds or removes the "ghost-coder" MCP server, i.e. our bridge,
// in a coding agent's own config, so Claude Code, Codex, Gemini CLI, Antigravity or the Antigravity CLI can send
// plans to the editor.
//  - Only that one entry is touched; the file is backed up first (<file>.ghost-coder.bak) and replaced atomically.
//  - Nothing here runs on its own: the panel's Connect / Disconnect buttons call it.
//  - Claude Code rewrites ~/.claude.json all the time, so it is changed through its own `claude mcp` command.
//  - Cursor is not in the list: agent.js keeps Cursor's own entry in ~/.cursor/mcp.json.
// The Visual Studio extension does the same (visualstudio/GhostCoder.Core/Agents); both bridges read the same
// window registry, so either one's entry works for both editors.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SERVER_NAME = 'ghost-coder';
const BACKUP_SUFFIX = '.ghost-coder.bak';
const CLI_TIMEOUT_MS = 30000;
const MAX_OUTPUT = 4000;

/** A problem the user should read (shown in the panel next to the agent). */
class AgentConfigError extends Error {}

function agentList(home, cli) {
  const gemini = path.join(home, '.gemini');
  return [
    { id: 'claude', name: 'Claude Code', file: path.join(home, '.claude.json'), claudeCli: true,
      installed: () => !!cli.find('claude') },
    { id: 'codex', name: 'Codex', file: path.join(home, '.codex', 'config.toml'), toml: true,
      installed: () => fs.existsSync(path.join(home, '.codex')) || !!cli.find('codex') },
    // ~/.gemini also exists when only Antigravity is installed.
    { id: 'gemini', name: 'Gemini CLI', file: path.join(gemini, 'settings.json'),
      installed: () => fs.existsSync(path.join(gemini, 'settings.json')) || !!cli.find('gemini') },
    { id: 'antigravity', name: 'Antigravity', file: path.join(gemini, 'antigravity', 'mcp_config.json'),
      installed: () => fs.existsSync(path.join(gemini, 'antigravity')) },
    // The Antigravity CLI (`agy`, Gemini CLI's successor) has its own list, apart from the IDE's.
    { id: 'agy', name: 'Antigravity CLI', file: path.join(gemini, 'config', 'mcp_config.json'),
      installed: () => fs.existsSync(path.join(gemini, 'antigravity-cli')) || !!cli.find('agy') },
  ];
}

const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
const samePath = (a, b) => {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return caseInsensitive ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};
// Errors worth showing next to the agent; anything else is a bug and is thrown.
const isConfigProblem = (err) => err instanceof AgentConfigError || (err && typeof err.code === 'string');

/**
 * @param opts.home     the user's home folder (agent configs live there)
 * @param opts.command  () => the bridge command this editor writes (to tell "connected" from "different")
 * @param opts.entry    async () => { command, args, env }: installs the bridge files and says how to run them
 * @param opts.cli      { find(name), run(file, args, { stdin, cwd, timeoutMs, maxOutput }?) }; tests replace it
 */
function createConnections(opts) {
  const home = opts.home || os.homedir();
  const cli = opts.cli || processCli(home);
  const agents = agentList(home, cli);

  const find = (id) => {
    const a = agents.find((x) => x.id === id);
    if (!a) throw new AgentConfigError(`Unknown agent: ${id}`);
    return a;
  };

  function status(agent) {
    const base = { id: agent.id, name: agent.name, file: agent.file };
    try {
      const installed = agent.installed();
      const { present, command } = readCommand(agent);
      if (!present) return { ...base, state: installed ? 'off' : 'missing' };
      if (command && samePath(command, opts.command())) return { ...base, state: 'connected' };
      // An older path, the other editor's bridge, or something else entirely: Connect replaces it.
      if (command && path.isAbsolute(command) && !fs.existsSync(command)) {
        return { ...base, state: 'different', error: `Its command no longer exists (${command}). Connect again to fix it.` };
      }
      return { ...base, state: 'different' };
    } catch (err) {
      if (!isConfigProblem(err)) throw err;
      return { ...base, state: 'off', error: err.message };
    }
  }

  async function runClaude(mayFail, args) {
    const claude = cli.find('claude');
    if (!claude) throw new AgentConfigError('The claude command was not found. Is Claude Code installed?');
    const r = await cli.run(claude, args);
    if (r.code === 0 || mayFail) return;
    const detail = r.output.length > 300 ? `${r.output.slice(0, 300)}…` : r.output;
    throw new AgentConfigError(`claude ${args.slice(0, 2).join(' ')} failed: ${detail}`);
  }

  return {
    list: () => agents.map(status),

    async connect(id) {
      const agent = find(id);
      if (!agent.installed()) throw new AgentConfigError(`${agent.name} was not found on this computer.`);
      const entry = await opts.entry();
      if (agent.claudeCli) {
        // `mcp add` refuses an existing name: remove ours first (fails harmlessly when there is none).
        if (status(agent).state !== 'off') await runClaude(true, ['mcp', 'remove', '--scope', 'user', SERVER_NAME]);
        const env = Object.entries(entry.env || {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
        await runClaude(false, ['mcp', 'add', '--scope', 'user', SERVER_NAME, ...env, '--', entry.command, ...entry.args]);
      } else {
        editFile(agent, (text) => (agent.toml ? codexToml.setServer(text, entry) : setJsonServer(text, agent, entry)));
      }
      return status(agent);
    },

    async disconnect(id) {
      const agent = find(id);
      if (status(agent).state === 'off') return status(agent);
      if (agent.claudeCli) await runClaude(false, ['mcp', 'remove', '--scope', 'user', SERVER_NAME]);
      else editFile(agent, (text) => (agent.toml ? codexToml.removeServer(text) : setJsonServer(text, agent, null)));
      return status(agent);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Config files                                                         */
/* ------------------------------------------------------------------ */

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Our server's command in the agent's config; present = the entry exists at all. */
function readCommand(agent) {
  const text = readIfExists(agent.file);
  if (text == null) return { present: false, command: null };
  if (agent.toml) return codexToml.readCommand(text);
  const servers = parseJson(text, agent).mcpServers;
  const present = !!servers && Object.prototype.hasOwnProperty.call(servers, SERVER_NAME);
  const server = present ? servers[SERVER_NAME] : null;
  return { present, command: server && typeof server.command === 'string' ? server.command : null };
}

/** The config as an object (empty file = empty object); refuses files it could not write back as they are. */
function parseJson(text, agent) {
  const name = path.basename(agent.file);
  if (!text.trim()) return {};
  let root;
  try {
    root = JSON.parse(text);
  } catch (err) {
    // Some agents accept comments in their settings; writing the file back would drop them.
    if (/\/\/|\/\*/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) throw new AgentConfigError(`${name} has comments, which Ghost Coder would lose. Add the server by hand.`);
    throw new AgentConfigError(`${name} is not valid JSON (${err.message}). Fix it, then try again.`);
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new AgentConfigError(`${name} is not a JSON object.`);
  const servers = root.mcpServers;
  if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) {
    throw new AgentConfigError(`"mcpServers" in ${name} is not an object.`);
  }
  return root;
}

/** The JSON config with our server set to `entry`, or removed when it is null. Newlines are kept as they were. */
function setJsonServer(text, agent, entry) {
  const root = parseJson(text, agent);
  if (entry) {
    root.mcpServers = root.mcpServers || {};
    root.mcpServers[SERVER_NAME] = { command: entry.command, args: entry.args, env: entry.env };
  } else if (root.mcpServers) {
    delete root.mcpServers[SERVER_NAME];
  }
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(root, null, 2).replace(/\n/g, newline) + newline;
}

/** Read, change, back up the original, write a temp file, swap it in. */
function editFile(agent, change) {
  const before = readIfExists(agent.file);
  const after = change(before == null ? '' : before);
  if (before != null && after === before) return;

  fs.mkdirSync(path.dirname(agent.file), { recursive: true });
  if (before != null && before.trim()) fs.copyFileSync(agent.file, agent.file + BACKUP_SUFFIX);
  const tmp = `${agent.file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, after, 'utf8');
    fs.renameSync(tmp, agent.file);
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) { /* moved into place */ }
  }
}

/* ------------------------------------------------------------------ */
/* Codex: ~/.codex/config.toml                                          */
/* ------------------------------------------------------------------ */
//
// Line by line, not a TOML parser: only the [mcp_servers.ghost-coder] table (and its sub-tables such as
// [mcp_servers.ghost-coder.env]) changes, every other line stays byte for byte. When the file defines ghost-coder
// in a form this can't edit safely (dotted keys, an inline mcp_servers table), it refuses instead of guessing.

const OUR_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:ghost-coder|"ghost-coder"|'ghost-coder')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;
const COMMAND_LINE = /^\s*command\s*=\s*(.*)$/;
const UNSUPPORTED = /^\s*(?:mcp_servers\s*=|mcp_servers\s*\.\s*["']?ghost-coder\b|["']?ghost-coder["']?\s*[.=])/;
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

const codexToml = {
  readCommand(text) {
    let present = false;
    let inOurs = false;
    for (const line of splitLines(text).lines) {
      if (ANY_HEADER.test(line)) {
        inOurs = OUR_HEADER.test(line);
        present = present || inOurs;
        continue;
      }
      const m = inOurs && COMMAND_LINE.exec(line);
      if (m) return { present, command: parseTomlString(m[1]) };
    }
    return { present, command: null };
  },

  setServer(text, entry) {
    const env = Object.entries(entry.env || {}).map(([k, v]) => {
      if (!BARE_KEY.test(k)) throw new AgentConfigError(`Unexpected environment variable name: ${k}`);
      return `${k} = ${tomlQuote(v)}`;
    });
    const block = [
      '[mcp_servers.ghost-coder]',
      `command = ${tomlQuote(entry.command)}`,
      `args = [${entry.args.map(tomlQuote).join(', ')}]`,
      ...(env.length ? [`env = { ${env.join(', ')} }`] : []),
    ];
    const { lines, newline, firstAt } = removeOurs(text);
    if (firstAt >= 0) {
      lines.splice(firstAt, 0, ...block);
      const next = firstAt + block.length;
      if (next < lines.length && lines[next].trim()) lines.splice(next, 0, ''); // before the next table
    } else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      if (lines.length) lines.push('');
      lines.push(...block);
    }
    return lines.join(newline) + newline;
  },

  removeServer(text) {
    const { lines, newline, firstAt } = removeOurs(text);
    if (firstAt < 0) return text;
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.length ? lines.join(newline) + newline : '';
  },
};

function removeOurs(text) {
  const { lines, newline } = splitLines(text);
  const kept = [];
  let firstAt = -1;
  let inOurs = false;
  for (const line of lines) {
    if (ANY_HEADER.test(line)) {
      inOurs = OUR_HEADER.test(line);
      if (inOurs && firstAt < 0) firstAt = kept.length;
    }
    if (inOurs) continue;
    if (UNSUPPORTED.test(line)) {
      throw new AgentConfigError("config.toml defines ghost-coder or mcp_servers in a form Ghost Coder can't edit safely. Change it by hand.");
    }
    kept.push(line);
  }
  return { lines: kept, newline, firstAt };
}

function splitLines(text) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop(); // final newline
  return { lines, newline };
}

/** A TOML basic string. */
function tomlQuote(value) {
  let s = '"';
  for (const c of String(value)) {
    if (c === '"') s += '\\"';
    else if (c === '\\') s += '\\\\';
    else if (c < ' ' || c === '\x7f') s += `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    else s += c;
  }
  return `${s}"`;
}

/** A one-line TOML string value (basic or literal, then an optional comment); null if it is not one. */
function parseTomlString(raw) {
  raw = raw.trim();
  if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    return end > 0 ? raw.slice(1, end) : null;
  }
  if (!raw.startsWith('"')) return null;
  const esc = { '"': '"', '\\': '\\', n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
  let s = '';
  for (let i = 1; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') return s;
    if (c !== '\\') { s += c; continue; }
    const e = raw[++i];
    if (e in esc) s += esc[e];
    else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 1, i + 5))) { s += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16)); i += 4; }
    else return null;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Running an agent's own command line tool                             */
/* ------------------------------------------------------------------ */

/**
 * Claude Code's editor extension ships its own `claude` binary and doesn't put it on PATH, so people who
 * only use the extension have no `claude` command. The extension and the CLI share ~/.claude.json, so the
 * bundled binary can run `claude mcp add` just as well. Returns the newest one found, or null.
 */
function bundledClaude(home) {
  const win = process.platform === 'win32';
  const roots = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.antigravity', '.vscode-oss']
    .map((d) => path.join(home, d, 'extensions'));
  const ver = (n) => (/claude-code-(\d+(?:\.\d+)*)/.exec(n) || [, '0'])[1].split('.').map(Number);
  const newer = (a, b) => {
    const x = ver(a);
    const y = ver(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
  };
  const found = [];
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root).filter((d) => /^anthropic\.claude-code-\d/.test(d)); } catch (_) { continue; }
    for (const d of dirs) {
      const bin = path.join(root, d, 'resources', 'native-binary', win ? 'claude.exe' : 'claude');
      try {
        if (!fs.statSync(bin).isFile()) continue;
        if (!win) fs.accessSync(bin, fs.constants.X_OK);
        found.push({ d, bin });
      } catch (_) { /* not usable */ }
    }
  }
  found.sort((a, b) => newer(b.d, a.d));
  return found.length ? found[0].bin : null;
}

/** Finds tools on PATH (plus the usual per-user install folders) and runs them without a shell. */
function processCli(home) {
  const win = process.platform === 'win32';
  const extra = [path.join(home, '.local', 'bin')]; // the native Claude Code installer's folder
  if (!win) extra.push(path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin');
  else extra.push(path.join(home, 'AppData', 'Local', 'agy', 'bin')); // the Antigravity CLI installer's folder
  return {
    find(name) {
      const dirs = (process.env.PATH || '').split(path.delimiter).map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean);
      for (const dir of [...dirs, ...extra]) {
        for (const ext of win ? ['.exe', '.cmd'] : ['']) {
          const candidate = path.join(dir, name + ext);
          try {
            if (!fs.statSync(candidate).isFile()) continue;
            if (!win) fs.accessSync(candidate, fs.constants.X_OK);
            return candidate;
          } catch (_) { /* not here */ }
        }
      }
      return name === 'claude' ? bundledClaude(home) : null;
    },
    run: (file, args, opts) => runCli(file, args, { cwd: home, ...opts }),
  };
}

function runCli(file, args, { cwd, stdin = '', timeoutMs = CLI_TIMEOUT_MS, maxOutput = MAX_OUTPUT }) {
  let command = file;
  let argv = args;
  let verbatim = false;
  if (process.platform === 'win32' && /\.cmd$/i.test(file)) {
    // npm shims only run through cmd.exe, which re-parses the line: refuse anything it would interpret.
    if ([file, ...args].some((a) => /[&|<>^%!"\r\n]/.test(a))) {
      return Promise.reject(new AgentConfigError(`Can't run ${path.basename(file)} safely with this path. Run the command by hand.`));
    }
    command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    argv = ['/d', '/s', '/c', `"${[file, ...args].map(quoteArg).join(' ')}"`];
    verbatim = true;
  }
  return new Promise((resolve, reject) => {
    // stdin is closed (after the question, if there is one): the tool must never wait for an answer.
    const child = spawn(command, argv, { cwd, windowsHide: true, windowsVerbatimArguments: verbatim, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (stdin) {
      child.stdin.on('error', () => {}); // it ended without reading: its exit code and output say why
      child.stdin.end(stdin);
    }
    let output = '';
    let stdout = ''; // the answer alone: tools print warnings on stderr
    const add = (chunk) => { if (output.length < maxOutput) output += chunk; };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { add(chunk); if (stdout.length < maxOutput) stdout += chunk; });
    child.stderr.on('data', add);
    const timer = setTimeout(() => {
      killTree(child);
      reject(new AgentConfigError(`${path.basename(file)} did not finish in ${timeoutMs / 1000} seconds.`));
    }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(new AgentConfigError(`Could not start ${path.basename(file)} (${err.message}).`)); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output: output.trim().slice(0, maxOutput), stdout: stdout.trim().slice(0, maxOutput) }); });
  });
}

/** Ends the tool and, on Windows, what it started: behind an npm shim the tool itself is a child of cmd.exe. */
function killTree(child) {
  if (process.platform !== 'win32') {
    child.kill();
    return;
  }
  const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  spawn(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
}

/** One argument as CommandLineToArgvW (and the C runtime) splits it back. */
function quoteArg(arg) {
  if (arg.length && !/[ \t\n\v"]/.test(arg)) return arg;
  let s = '"';
  let slashes = 0;
  for (const c of arg) {
    if (c === '\\') { slashes++; continue; }
    // Backslashes are literal unless they precede a quote: then each one must be doubled.
    s += '\\'.repeat(c === '"' ? slashes * 2 + 1 : slashes) + c;
    slashes = 0;
  }
  return `${s}${'\\'.repeat(slashes * 2)}"`;
}

module.exports = { createConnections, processCli, AgentConfigError, SERVER_NAME, _test: { codexToml, quoteArg, setJsonServer, bundledClaude } };
