'use strict';

const fs = require('fs');
const path = require('path');

// Prompt templates are shared with the Visual Studio extension (shared/prompts). {{name}} placeholders are
// filled in one pass, so a value (e.g. the language setting) is never expanded again.
const PROMPTS = path.join(__dirname, '..', 'shared', 'prompts');
const readPrompt = (f) => fs.readFileSync(path.join(PROMPTS, f), 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
const RULES = readPrompt('plan-rules.md');
const SYSTEM = readPrompt('system.md');
const VARIANTS = JSON.parse(readPrompt('variants.json'));

function renderPrompt(template, vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!Object.prototype.hasOwnProperty.call(vars, k)) throw new Error(`Unknown prompt placeholder: {{${k}}}`);
    return String(vars[k]);
  });
}

// Plan rules: used by both the direct API mode and the Cursor Agent mode.
const planRules = (language, agent) => renderPrompt(RULES, { language, ...VARIANTS[agent ? 'agent' : 'editor'] });

const SYSTEM_PROMPT = (language) => renderPrompt(SYSTEM, { language, planRules: planRules(language, false) });

function buildUserMessage({ fileName, languageId, text, cursorLine, selection, prompt, projectFiles = [], otherFiles = [] }) {
  const MAX = 120000;
  let content = text;
  let note = '';
  if (content.length > MAX) {
    const lines = text.split('\n');
    const from = Math.max(0, cursorLine - 800);
    const to = Math.min(lines.length, cursorLine + 800);
    content = lines.slice(from, to).join('\n');
    note = `(File truncated: showing lines ${from + 1}-${to} of ${lines.length}.)\n`;
  }
  const filesList = projectFiles.length
    ? `Project files (relative to project root):\n${projectFiles.join('\n')}\n\n`
    : 'No project folder is open: only the current file is available, do not create or delete files.\n\n';
  const others = otherFiles
    .map((f) => `<other_open_file path="${f.path}">\n${f.text}\n</other_open_file>\n`)
    .join('');
  return `${filesList}${others}Currently open file: ${fileName}
Language: ${languageId}
Cursor is at line ${cursorLine + 1}.
${selection ? `Selected text:\n<selection>\n${selection}\n</selection>\n` : ''}${note}
<file>
${content}
</file>

Task:
${prompt}`;
}

async function callClaude({ apiKey, model, maxTokens, system, user, signal }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    let msg = body;
    try { msg = JSON.parse(body).error.message; } catch (_) { /* use the raw text */ }
    throw new Error(`API error (${res.status}): ${msg}`);
  }
  const data = JSON.parse(body);
  return (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
}

const KINDS = ['type', 'delete_code', 'create_file', 'delete_file'];

function parsePlan(raw) {
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first === -1 || last === -1) throw new Error('The model did not return a JSON plan.');
  return normalizePlan(JSON.parse(raw.slice(first, last + 1)));
}

function normalizePlan(input) {
  const plan = { ...input };
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) throw new Error('The plan has no steps.');
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  plan.steps = plan.steps
    .filter((s) => s && typeof s === 'object')
    .map((s, i) => {
      const kind = KINDS.includes(s.kind) ? s.kind : 'type';
      const step = {
        kind,
        file: str(s.file),
        title: String(s.title || `Step ${i + 1}`),
        explanation: String(s.explanation || ''),
        anchor: kind === 'type' ? str(s.anchor) && s.anchor : null,
        code: typeof s.code === 'string'
          ? s.code.replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '')
          : '',
      };
      return step;
    })
    .filter((s) => {
      if (s.kind === 'type' || s.kind === 'delete_code') return !!s.code.trim();
      return !!s.file;
    });
  if (plan.steps.length === 0) throw new Error('The plan has no valid steps.');
  plan.summary = String(plan.summary || '');
  return plan;
}

module.exports = { SYSTEM_PROMPT, planRules, renderPrompt, buildUserMessage, callClaude, parsePlan, normalizePlan };
