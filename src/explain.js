'use strict';

// "Explain this line": a short explanation of the line the user is typing, asked with the user's API key or, without
// one, through a connected agent's own command (one question, no tools). Only the step is sent, never the file.
// The prompt and the helpers are shared with the Visual Studio extension (shared/testcases/explain.json).

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_CODE = 8000;
const MAX_TOKENS = 4000; // the answer is 2-4 sentences; the rest is room for the model's thinking

/** The line of `text` that holds `index`: { number (from 1), text (trimmed) }. */
function lineAt(text, index) {
  const at = Math.max(0, Math.min(index, text.length));
  const number = text.slice(0, at).split('\n').length;
  return { number, text: text.split('\n')[number - 1].trim() };
}

/** The line to type next: the one with the first character that is not whitespace from `index` on (else the last one). */
function currentLine(code, index) {
  const at = Math.max(0, Math.min(index, code.length));
  const skip = code.slice(at).search(/\S/);
  return lineAt(code, skip >= 0 ? at + skip : code.trimEnd().length);
}

function buildExplainMessage({ file, title, explanation, code, line, typed }) {
  const shown = code.length > MAX_CODE ? `${code.slice(0, MAX_CODE)}\n(cut)` : code;
  return `File: ${file || '(the open file)'}\nStep: ${title}\n${explanation ? `What the step does: ${explanation}\n` : ''}`
    + `\n<code>\n${shown}\n</code>\n\nThe line to explain (line ${line.number}):\n<line>\n${line.text}\n</line>`
    + (typed ? `\n\nThe student typed this instead:\n<typed>\n${typed}\n</typed>` : '');
}

/* ------------------------------------------------------------------ */
/* Asking a connected agent                                            */
/* ------------------------------------------------------------------ */

const ASK = { timeoutMs: 90000, maxOutput: 40000 }; // an agent starts up and thinks: slower than its other commands
const CODEX_OFF = ['shell_tool', 'apps', 'plugins', 'hooks', 'memories', 'multi_agent', 'image_generation', 'browser_use', 'computer_use'];
const AGY_SETTINGS = JSON.stringify({ allowNonWorkspaceAccess: false,
  permissions: { allow: [], ask: [], deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'] } });
const GEMINI_POLICY = '# Ghost Coder, "Explain this line": Gemini CLI answers without using any tool.\n[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n';

// Per command: `args`, and `stdin` when the question goes in there (npm's .cmd shims can't take it as an argument).
const ASKERS = {
  claude: { name: 'Claude Code',
    ask: (system, user) => ({ args: ['-p', user, '--system-prompt', system, '--tools', '', '--strict-mcp-config',
      '--output-format', 'text', '--no-session-persistence'], stdin: '' }) },
  // -c features.x=false and not --disable x: a version that doesn't know x ignores it.
  codex: { name: 'Codex', login: 'codex login',
    ask: (system, user) => ({ args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config',
      '--ignore-rules', '--color', 'never', '-c', 'web_search=disabled', '-c', 'model_reasoning_effort=low',
      ...CODEX_OFF.flatMap((f) => ['-c', `features.${f}=false`]), '-'], stdin: `${system}\n\n${user}` }) },
  gemini: { name: 'Gemini CLI', login: 'gemini',
    ask: (system, user, policy) => ({ args: ['--policy', policy, '--skip-trust', '--allowed-mcp-server-names', 'none',
      '--extensions', 'none', '-o', 'json'], stdin: `${system}\n\n${user}` }) },
  agy: { name: 'Antigravity CLI', login: 'agy login',
    ask: (system, user) => ({ args: ['--sandbox', '--disable-slash-commands', '--effort', 'low', '--settings', AGY_SETTINGS,
      '--output-format', 'json', '-p', `${system}\n\n${user}`], stdin: '' }) },
};

/** The command that answers for an agent of the panel's list: the Antigravity editor has none, its CLI uses the same account. */
const commandOf = (id) => (id === 'antigravity' ? 'agy' : id);

/**
 * Which connected agent is asked: the one that made the running plan (`first`, as the bridge named it), then in the
 * order the user connected them. Only those whose command is installed. null: none.
 */
function pickAsker(connected, first, order, hasCommand) {
  const top = (first || '').toLowerCase();
  const rank = (id) => (top && top.includes(id) ? -1 : order.includes(id) ? order.indexOf(id) : order.length);
  const ids = connected.map((id, i) => [id, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([id]) => commandOf(id));
  return ids.find((id) => ASKERS[id] && hasCommand(id)) || null;
}

function parseJson(text) {
  try { return JSON.parse(text.slice(text.indexOf('{'))); } catch (_) { return null; }
}

/** The agent's answer from its finished run { code, stdout, output }. Throws an Error the user can read. */
function readAnswer(id, r) {
  // Only stdout is the answer: stderr may hold a warning (e.g. about the sign-in).
  let text = r.code === 0 ? r.stdout : '';
  if (id === 'gemini') {
    // Gemini CLI can crash while it exits on Windows, after the complete answer: the JSON counts, not the exit code.
    const j = parseJson(r.stdout);
    text = j && typeof j.response === 'string' ? j.response : '';
  } else if (id === 'agy') {
    const j = parseJson(r.stdout);
    text = r.code === 0 && j && j.status === 'SUCCESS' && typeof j.response === 'string' ? j.response : '';
  }
  text = text.trim();
  if (text) return text;
  const { name, login } = ASKERS[id];
  if (id === 'gemini' && /UNSUPPORTED_CLIENT/.test(r.output)) {
    throw new Error('Google no longer supports Gemini CLI for this account. Connect the Antigravity CLI instead.');
  }
  if (login && /sign(ing)? in|log(ging)? in|logged out|unauthorized|unauthenticated/i.test(r.output)) {
    throw new Error(`${name} needs you to sign in again: run "${login}" in a terminal.`);
  }
  throw new Error(`${name} gave no answer${r.output ? `: ${r.output.slice(0, 200)}` : '.'}`);
}

/** Asks an agent's command (`id`: a key of ASKERS, `cli`: agents.processCli). */
async function askAgent(cli, id, system, user) {
  const file = cli.find(id);
  if (!file) throw new Error(`The ${id} command was not found.`);
  // An empty folder of our own: no project, no AGENTS.md / GEMINI.md of the user's folders.
  const home = process.env.GHOST_CODER_HOME || path.join(os.homedir(), '.ghost-coder');
  const cwd = path.join(home, 'ask');
  fs.mkdirSync(cwd, { recursive: true });
  const policy = path.join(home, 'gemini-no-tools.toml');
  if (id === 'gemini') fs.writeFileSync(policy, GEMINI_POLICY);
  const { args, stdin } = ASKERS[id].ask(system, user, policy);
  const r = await cli.run(file, args, { ...ASK, stdin, cwd });
  if (id === 'agy') {
    // agy keeps every question in its list of conversations: take ours out again. The answer doesn't wait for that.
    const j = parseJson(r.stdout);
    if (j && /^[0-9a-f-]{36}$/i.test(j.conversation_id || '')) {
      cli.run(file, ['conversations', 'clean', '--yes', j.conversation_id])
        .catch((err) => console.error(`Ghost Coder: couldn't remove the question from agy's conversations: ${err.message}`));
    }
  }
  return readAnswer(id, r);
}

module.exports = { lineAt, currentLine, buildExplainMessage, pickAsker, readAnswer, askAgent, ASKERS, MAX_TOKENS };
