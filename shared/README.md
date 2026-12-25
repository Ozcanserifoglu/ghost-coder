# shared/

Everything both editor integrations use, so Visual Studio Code (and its forks: Cursor, Antigravity,
Windsurf) and Visual Studio behave and look the same. Change things here once instead of twice.

| Path | What | Used by |
|---|---|---|
| `panel/` | The Ghost Coder side panel (HTML/CSS/JS): progress, current step, step list, task input, settings | VS Code webview (`src/extension.js`), Visual Studio WebView2 tool window (`visualstudio/GhostCoder/UI`) |
| `panel/PROTOCOL.md` | Messages between the panel and the editor | both hosts |
| `tools.json` | MCP tool definitions, including the plan step schema | `src/agent.js` (`require`), `McpServer` (embedded resource) |
| `prompts/` | LLM prompt templates: `system.md` (editor API mode), `plan-rules.md` (also in the agent rule), `explain.md` ("Explain this line") and `variants.json` (the agent/editor wording). `{{name}}` placeholders, filled in one pass | `src/llm.js`, `PromptTemplates` (embedded resources) |
| `testcases/*.json` | Test cases for the matcher, plan normalizer and plan validator | `test/shared.test.js` (`npm test`), `SharedCaseTests.cs` (`dotnet test`) |

## Shared test cases

Both editors run the same cases, so a behavior difference between them fails a test. The VS Code extension
is the reference: when the two disagree, fix the Visual Studio side.

- `matcher.json` → `match`: `target`, `typed`, optional `nested` (outside-in brackets) and `indentSensitive`;
  `expect` lists only the fields to check (`error`, `done`, `targetIndex`, `errorAt`, `holeAt`, `holes` = count,
  `reason`); `ghost` maps a hint mode (`line`, `word`) to the expected ghost text. Plus small helper sections
  (`bracketPairs`, `findLoose`, `adjustRegion`, `shiftOffset`).
- `normalize.json`: a raw plan as `input` and either the normalized `expect` (summary + steps) or the `error` message.
- `validate.json`: project `files` (paths relative to the project root), a raw `plan` and the exact `errors`.
- `prompts.json`: `render` cases for the `{{name}}` templates, and words the real prompts must (not) contain.
- `stats.json`: a session's events → its summary (`session`), what a step earns (`stepCredit`) and the day
  functions (`addSession`, `prune`, `streak`, `totals`, `parse`).
- `user-message.json`: what a plan request sends (`cases`), and the request again after a plan that didn't fit (`retry`).
- `secret-files.json`: file names whose content is never sent without asking (`secret`), and look-alikes (`normal`).
- `explain.json`: which line "Explain this line" explains (`currentLine`), what it sends (`message`), which
  connected agent is asked without an API key (`pick`), with which command line (`command`), and how its output is read (`answer`).
- `mistakes.json`: the mistyped lines: reading the file (`parse`), adding a session (`add`), what to practise
  (`practice`), what a practice changes (`settle`), and what the panel (`message`) and an agent (`struggled`) see.
- `planfile.json`: a plan as a file: `export`, `parse`, its `fileName`, what the user is shown before it starts
  (`describe`) and which files need a second look before sharing (`secretFiles`).
- `history.json`, `models.json`, `usage.json`: recent plans, the model list and the agents' plan limits.

## Stats file

Both editors add every finished or stopped session to `~/.ghost-coder/stats.json` (`$GHOST_CODER_HOME` if set):

```json
{ "version": 1, "days": { "2026-10-21": { "sessions": 2, "finished": 1, "stopped": 1, "steps": 9,
  "skippedSteps": 1, "chars": 340, "lines": 12, "mistakes": 5, "activeSeconds": 210, "agents": { "api": 2 } } } }
```

Days are local dates; the last 400 are kept. Writers hold `stats.json.lock` (created exclusively; older than
10 s counts as abandoned), then write a temp file and rename it over `stats.json`. An unreadable file is moved
to `stats.json.corrupt-<ms>`; a file with a higher `version` is never overwritten.

`history.json` (recent plans) and `mistakes.json` (mistyped lines) in the same folder are written the same way. An
unreadable one of these counts as empty.

Case names must be unique within a file (Visual Studio shows each case as its own test).

## How a host shows the panel

1. Read `panel/panel.html`, `panel/panel.css`, `panel/ghost.js` and `panel/panel.js`.
2. Replace the placeholders in the HTML: `{{CSP_SOURCE}}` (the webview's CSP source, or an empty string),
   `{{NONCE}}` (a fresh random value), `{{STYLE}}` (the CSS), `{{GHOST}}` (`ghost.js`, the mascot) and
   `{{SCRIPT}}` (`panel.js`).
3. Load the result as the panel's HTML. Everything is inline, so no file URLs or virtual hosts are needed.
4. Exchange messages as described in `panel/PROTOCOL.md`. The panel detects the host by itself
   (`acquireVsCodeApi` in VS Code, `window.chrome.webview` in WebView2).

All text shown by the panel lives in `STRINGS` at the top of `panel/panel.js`, so a translation is one table.
