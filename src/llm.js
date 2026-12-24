'use strict';

const fs = require('fs');
const path = require('path');

// Prompt templates are shared with the Visual Studio extension (shared/prompts). {{name}} placeholders are
// filled in one pass, so a value (e.g. the language setting) is never expanded again.
const PROMPTS = path.join(__dirname, '..', 'shared', 'prompts');
const readPrompt = (f) => fs.readFileSync(path.join(PROMPTS, f), 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
const RULES = readPrompt('plan-rules.md');
const SYSTEM = readPrompt('system.md');
const EXPLAIN = readPrompt('explain.md');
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

const EXPLAIN_PROMPT = (language) => renderPrompt(EXPLAIN, { language });

// Files that usually hold passwords or keys (shared/testcases/secret-files.json). Judged by the name only.
const SECRET_FILES = [
  /^\.env(\..+)?$/, /\.env$/, /^\.(npmrc|pypirc|netrc|git-credentials|pgpass|htpasswd)$/, /^_netrc$/,
  /^credentials(\.json)?$/, /^secrets\.(json|ya?ml|toml)$/, /^local\.settings\.json$/, /^service-account.*\.json$/,
  /\.(tfvars|pem|key|pfx|p12|jks|keystore|ppk|kdbx)$/, /^id_(rsa|dsa|ecdsa|ed25519)$/, /^kubeconfig$/,
];
const ENV_TEMPLATE = /^\.env\.(example|sample|template|dist)$/;

/** Whether a file's content must not go out with a plan request without asking. */
function isSecretFile(file) {
  const name = String(file || '').split(/[\\/]/).pop().toLowerCase();
  return !ENV_TEMPLATE.test(name) && SECRET_FILES.some((re) => re.test(name));
}

/** The request again, after the plan it gave did not fit the files. */
const buildRetryMessage = (message, errors) => `${message}\n\nA plan you made for this task was rejected because it does not fit the files. `
  + `Return a complete corrected plan. Problems:\n- ${errors.join('\n- ')}`;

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

// Effort levels of the Messages API (output_config.effort); a model supports some of them (see parseModels).
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

async function callClaude({ apiKey, model, maxTokens, system, user, signal, effort, cutOff = 'The plan was cut off (max_tokens reached). Try a smaller task.' }) {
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
      ...(EFFORTS.includes(effort) ? { output_config: { effort } } : {}),
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    let msg = body;
    try { msg = JSON.parse(body).error.message; } catch (_) { /* use the raw text */ }
    throw new Error(`API error (${res.status}): ${msg}`);
  }
  const data = JSON.parse(body);
  if (data.stop_reason === 'refusal') {
    const explanation = data.stop_details && data.stop_details.explanation;
    throw new Error(`The model declined this request.${explanation ? ` ${explanation}` : ''}`);
  }
  if (data.stop_reason === 'max_tokens') {
    throw new Error(cutOff);
  }
  return (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
}

/**
 * The models of a GET /v1/models page (shared/testcases/models.json): [{ id, name, efforts }], efforts = the effort
 * levels the model supports (none: it takes no effort setting). Only Claude models; the API's order (newest first).
 */
function parseModels(body) {
  const seen = new Set();
  const models = [];
  for (const m of body && Array.isArray(body.data) ? body.data : []) {
    if (!m || typeof m.id !== 'string' || !m.id.startsWith('claude-') || seen.has(m.id)) continue;
    seen.add(m.id);
    const eff = m.capabilities && m.capabilities.effort;
    models.push({
      id: m.id,
      name: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.id,
      efforts: eff && eff.supported === true ? EFFORTS.filter((level) => eff[level] && eff[level].supported === true) : [],
    });
  }
  return models;
}

/** The models this API key can use (the panel's model picker). */
async function listModels({ apiKey, signal }) {
  const models = [];
  let after = '';
  for (let page = 0; page < 5; page++) { // one page of 1000 holds them all; the loop only guards against a long list
    const res = await fetch(`https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, {
      signal,
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try { msg = JSON.parse(text).error.message; } catch (_) { /* use the raw text */ }
      throw new Error(`API error (${res.status}): ${msg}`);
    }
    const body = JSON.parse(text);
    models.push(...parseModels(body));
    if (!body.has_more || typeof body.last_id !== 'string') break;
    after = body.last_id;
  }
  return models;
}

const KINDS = ['type', 'delete_code', 'create_file', 'delete_file', 'run'];

/**
 * Whether a "run" step's command may be shown to the user for copying: one line, and nothing in it that a terminal
 * would act on by itself or that shows differently from what it is (control and text direction characters).
 */
const isRunnable = (command) => command.length <= 500 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(command);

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
        file: kind === 'run' ? null : str(s.file),
        title: String(s.title || `Step ${i + 1}`),
        explanation: String(s.explanation || ''),
        anchor: kind === 'type' ? str(s.anchor) && s.anchor : null,
        code: typeof s.code === 'string'
          ? s.code.replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '')
          : '',
      };
      if (kind === 'run') step.code = step.code.trim();
      return step;
    })
    .filter((s) => {
      if (s.kind === 'type' || s.kind === 'delete_code' || s.kind === 'run') return !!s.code.trim();
      return !!s.file;
    });
  if (plan.steps.length === 0) throw new Error('The plan has no valid steps.');
  plan.summary = String(plan.summary || '');
  return plan;
}

module.exports = { SYSTEM_PROMPT, EXPLAIN_PROMPT, planRules, renderPrompt, buildUserMessage, buildRetryMessage, isSecretFile, callClaude, parsePlan, normalizePlan, isRunnable, EFFORTS, parseModels, listModels };
