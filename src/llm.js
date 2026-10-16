'use strict';

// Plan rules: used by both the direct API mode and the Cursor Agent mode.
const planRules = (language, agent) => `Every step has "kind", "file", "title" and "explanation", plus kind-specific fields:
- {"kind": "type",        "file": ..., "anchor": null or "existing line", "code": "code the user types"}
- {"kind": "delete_code", "file": ..., "code": "existing code the user deletes, copied verbatim"}
- {"kind": "create_file", "file": "path/of/new/file"}   (the user creates an EMPTY file; its content comes in following "type" steps)
- {"kind": "delete_file", "file": "path/of/file"}

Fields:
- "file": ${agent
    ? 'path relative to project_root (or an absolute path). Always set it.'
    : 'path relative to the project root, written exactly like the paths in the project file list; null means the currently open file.'}
- "title": very short step title (in ${language}).
- "explanation": 1-3 sentences: what this step does and why; teach the concept (in ${language}).

Rules:
- Order steps the way an experienced developer would actually work, not top-to-bottom. E.g. create and write a new module before importing it; imports first, then a skeleton/signature with its closing brace, then the body, then usages.
- "type" steps are small: 1-12 lines. Prefer more, smaller steps.
- To MODIFY existing code: a "delete_code" step for the old lines, immediately followed by a "type" step with "anchor": null in the same file. That code is typed exactly where the deleted code was.
- "delete_code": delete whole lines or whole blocks, never a fragment inside a line. Copy the lines verbatim from the current file content; choose text that is unique in the file. Keep deletions minimal: never delete and retype lines that stay the same.
- "anchor" decides where a "type" step goes:
  - null: if it is the first edit in that file, ${agent ? 'at the end of the file' : "at the user's cursor (open file) or at the end of the file (any other file, including newly created ones)"}; otherwise right after the previous step's code in that file (or where code was just deleted).
  - otherwise: copy one COMPLETE existing line exactly (from the file, or a line typed in an earlier step). The code is typed on a new line right after that line. Pick a unique line.
- Use "create_file" / "delete_file" only when the task really needs it. A "type" step must never target a file that does not exist yet and was not created by an earlier "create_file" step.
- "code" must be syntactically correct, follow the file's existing style, use ABSOLUTE indentation (include the leading spaces the line will have in the file), and must not repeat the anchor line.
- Do not put comments in "code" that merely restate the explanation.`;

const SYSTEM_PROMPT = (language) => `You are a coding tutor embedded in a code editor. The user describes a task.
You find the correct solution, but you DO NOT apply it. Instead you produce a step-by-step plan that the USER carries out by hand:
they type every line themselves (your code is shown to them as ghost text), and they also create files, delete files and delete code themselves.

Respond with ONLY a JSON object, no markdown fences, in this shape:
{
  "summary": "short explanation of the approach and why (in ${language})",
  "steps": [ ...steps... ]
}

${planRules(language, false)}`;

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

module.exports = { SYSTEM_PROMPT, planRules, buildUserMessage, callClaude, parsePlan, normalizePlan };
