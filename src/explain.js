'use strict';

// "Explain this line": a short explanation of the line the user is typing, asked with the user's API key or, without
// one, through the connected Claude Code (`claude -p`, no tools, nothing saved). Only the step is sent, never the file.
// The prompt and the helpers are shared with the Visual Studio extension (shared/testcases/explain.json).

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

/** The Claude Code command line: one answer, no tools, no MCP servers, nothing kept. */
const claudeArgs = (system, user) => ['-p', user, '--system-prompt', system, '--tools', '', '--strict-mcp-config',
  '--output-format', 'text', '--no-session-persistence'];

/** Asks Claude Code (`cli`: agents.processCli). */
async function askClaudeCode(cli, system, user) {
  const claude = cli.find('claude');
  if (!claude) throw new Error('The claude command was not found.');
  const r = await cli.run(claude, claudeArgs(system, user));
  // Only stdout is the answer: stderr may hold a warning (e.g. about the sign-in).
  if (r.code !== 0 || !r.stdout) throw new Error(`Claude Code gave no answer${r.output ? `: ${r.output.slice(0, 200)}` : '.'}`);
  return r.stdout;
}

module.exports = { lineAt, currentLine, buildExplainMessage, claudeArgs, askClaudeCode, MAX_TOKENS };
