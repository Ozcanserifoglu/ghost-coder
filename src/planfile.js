'use strict';

// A plan as a file (*.ghostplan.json) to give to someone else. It holds the task and the steps, nothing about this
// computer: no project path, no agent, no typing results. A plan file comes from anywhere, so it is checked like an
// agent's plan before it starts, its files must stay inside the project, and its commands are only ever shown.
// The rules are the same in both editors (shared/testcases/planfile.json).

const { normalizePlan, isSecretFile } = require('./llm');

const FORMAT = 1;
const MAX_BYTES = 1024 * 1024;
const EXTENSION = '.ghostplan.json';

const isAbsolute = (file) => /^([a-zA-Z]:|[\\/])/.test(file);
const slashes = (file) => file.replace(/\\/g, '/');

/** A step's file relative to the project, or null when it is outside of it. */
function relativeFile(root, file) {
  let rel = slashes(file);
  if (isAbsolute(rel)) {
    const base = slashes(root || '').replace(/\/+$/, '');
    const windows = /^[a-zA-Z]:/.test(base);
    const starts = windows ? rel.toLowerCase().startsWith(`${base.toLowerCase()}/`) : rel.startsWith(`${base}/`);
    if (!base || !starts) return null;
    rel = rel.slice(base.length + 1);
  }
  return !rel || rel.split('/').includes('..') ? null : rel;
}

/** A recent plan (history.js) -> the object that goes into the file. */
function exportPlan(entry) {
  return {
    ghostCoderPlan: FORMAT,
    task: entry.task,
    summary: entry.summary,
    steps: entry.steps.map((s, i) => {
      const out = { kind: s.kind };
      if (s.kind !== 'run') {
        out.file = relativeFile(entry.root, s.file);
        if (!out.file) throw new Error(`Step ${i + 1} uses a file outside the project, so this plan can't be shared.`);
      }
      out.title = s.title;
      if (s.explanation) out.explanation = s.explanation;
      if (s.anchor) out.anchor = s.anchor;
      if (s.code) out.code = s.code;
      return out;
    }),
  };
}

/** The file's text -> { task, summary, steps }; throws with a message for the user. */
function parsePlanFile(text) {
  let raw = null;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { /* below */ }
  if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.ghostCoderPlan) || raw.ghostCoderPlan < 1) throw new Error('This is not a Ghost Coder plan file.');
  if (raw.ghostCoderPlan > FORMAT) throw new Error('This plan file was made by a newer version of Ghost Coder.');
  const plan = normalizePlan({ summary: raw.summary, steps: raw.steps });
  plan.steps.forEach((s, i) => {
    if (s.kind === 'run') return;
    if (!s.file) throw new Error(`Step ${i + 1} has no file.`);
    if (isAbsolute(s.file) || !relativeFile('', s.file)) throw new Error(`Step ${i + 1} has a file outside the project: ${s.file}`);
  });
  return { task: typeof raw.task === 'string' ? raw.task : '', summary: plan.summary, steps: plan.steps };
}

/** "Sort the scores" -> "sort-the-scores.ghostplan.json". */
function planFileName(entry) {
  const slug = (entry.task || entry.summary || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0131/g, 'i')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
  return `${slug || 'plan'}${EXTENSION}`;
}

/** What to tell the user before a shared plan starts: its files, and the commands it will ask them to run. */
function describePlan(plan) {
  const files = [...new Set(plan.steps.filter((s) => s.file).map((s) => slashes(s.file)))];
  const commands = plan.steps.filter((s) => s.kind === 'run').map((s) => s.code);
  const cut = (list, max) => (list.length > max ? [...list.slice(0, max), `... and ${list.length - max} more`] : list);
  return `${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}`
    + (files.length ? `\n\nFiles:\n${cut(files, 10).join('\n')}` : '')
    + (commands.length ? `\n\nIt asks you to run these commands. Check them first:\n${cut(commands, 10).join('\n')}` : '');
}

/** The files of a plan whose content should not be given away without a second look. */
const secretFilesOf = (steps) => [...new Set(steps.filter((s) => s.code && s.file && isSecretFile(s.file)).map((s) => s.file))];

module.exports = { exportPlan, parsePlanFile, planFileName, describePlan, secretFilesOf, MAX_BYTES, EXTENSION };
