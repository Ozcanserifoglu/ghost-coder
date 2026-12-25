# Panel ⇄ editor protocol

Messages are plain JSON objects with a `type` field. Unknown types and unknown fields are ignored on both
sides, so a host may send more than this document lists and an older panel keeps working.

Everything the panel displays that came from a plan (titles, explanations, code, paths, the prompt) is
untrusted text from a model or an agent: the panel always escapes it and never interprets it as HTML.

## Editor → panel

### `host` — once after `ready`, and again whenever a setting changes
```json
{
  "type": "host",
  "name": "vscode",                 // "vscode" | "visualstudio"
  "mcp": "127.0.0.1:52814",         // agent endpoint, or null when not running
  "hasApiKey": true,                // an Anthropic API key is stored (direct mode)
  "disableConflicting": true,       // IntelliSense / inline suggestions / auto brackets off during a session
  "saveAfterEveryLine": true,      // save the file after each correctly typed line during a session
  "ghostMode": "line",              // the hint mode new sessions start in: "line" | "word" | "off"
  "tabAccept": "line",              // what Tab completes: "line" | "word" | "off"
  "openOnStartup": true,            // optional: the panel opens when the editor starts
  "autoUpdate": true,               // optional: look for new versions by itself (see `update`)
  "editorGuide": true,              // optional: the guide in the editor (step title, Why?, Skip, Hint) is on
  "shareMistakes": true,            // optional: ghost_coder_status names the lines the user mistyped
  "alwaysOnTop": false,             // optional: the panel's window stays above other apps (features.window hosts)
  "features": { "reveal": true },   // optional actions this host supports
  "version": "0.7.0"                // optional: the extension's version, shown on the settings page
}
```
`features.window: true` — the panel is the host's own small borderless window (Visual Studio), not a docked view: the
panel draws its own card, a close button, lets the header drag the window and reports its height
(`resizeWindow` / `dragWindow` / `closeWindow` below). Hosts without it never receive those messages.
`features.compact: true` — the same compact, widget-like look in a docked view (the VS Code family's side bar), without
the window behaviour. `features.window` implies it.
`features.planFiles: true` — the host can save a recent plan as a file and open one (`sharePlan` / `openPlanFile`).
`features.terminal: true` — the host can bring its terminal to the front (`openTerminal`).
`openOnStartup` / `alwaysOnTop` / `recallMode` / `autoUpdate` / `editorGuide` / `shareMistakes` — sent only by hosts that have the option; the panel shows a switch
(settings → Editor) for each one it receives and answers with `setOpenOnStartup` / `setAlwaysOnTop` /
`setRecallMode` / `setAutoUpdate` / `setEditorGuide` / `setShareMistakes`. `recallMode` (off by default): a recent plan started again gets fewer hints with every run.

`model` / `effort` — sent only by hosts that call the API themselves (Generate plan with the user's API key): the model
it asks and the effort level for it (`low`, `medium`, `high`, `xhigh`, `max`; empty: the model's own default). The panel
then shows a model picker and an effort picker in settings → Editor, asks for the models with `listModels` once it
has an API key, and answers a choice with `setModel` / `setEffort`.

### `models` — the answer to `listModels`: the models the API key can use

```jsonc
{ "type": "models",
  "models": [ { "id": "claude-opus-5-5", "name": "Claude Opus 5.5", "efforts": ["low", "medium", "high", "xhigh", "max"] } ],
  "error": "…" }          // optional: why the list could not be loaded (models is then empty)
```

`efforts` are the effort levels the model supports, lowest first; none: the model takes no effort setting (the picker
is disabled). Both editors build the list from `GET /v1/models` the same way (`shared/testcases/models.json`).

### `update` — the answer to `checkUpdates` / `installUpdate`, and what the check at the start found
```jsonc
{ "type": "update",
  "status": "available",           // "latest" | "available" | "installing" | "installed" | "error"
  "current": "0.14.1",             // installed version (normalized, no leading v)
  "latest": "0.15.0",              // newest GitHub release tag (omitted on some errors)
  "url": "https://github.com/…", // release page when known
  "canInstall": true,              // optional: the host can install it (the panel offers Install)
  "message": "…" }                 // optional: why the check/install failed (status "error")
```
The host compares the installed extension version to the latest GitHub Release for
`Ozcanserifoglu/ghost-coder`. With `autoUpdate` on (default) the VS Code family downloads and installs a newer
version by itself (`installing` → `installed`), then asks the user to reload; Visual Studio only looks for one when it
starts, because its installer needs Visual Studio closed. A host never installs a file whose SHA-256 is not the one
GitHub lists for the release asset. For `available` with `canInstall` the panel shows a banner with Install
(`installUpdate`); the result is also under Settings, where `openUpdate` opens the release page.

### `state` — after `ready` and on every change of the session
```json
{
  "type": "state",
  "phase": "in_progress",           // "idle" | "preparing" | "in_progress" | "finished" | "stopped"
  "prompt": "add a divide method",  // the user's task, may be empty (agent plans)
  "summary": "…",                   // the plan's summary
  "agent": "Claude Code",           // who made the plan: "api" (in the editor), the agent's clientInfo title/name
                                    // passed on by the bridge, "mcp" (an agent that did not name itself),
                                    // "file" (a shared plan file) or "practice" (the user's own mistyped lines)
  "stepIdx": 3,                     // index of the current step
  "ghostMode": "line",              // "line" | "word" | "off"
  "recall": 0,                      // recall mode: the run number of a plan started again (2, 3, …), else 0; the
                                    // panel tags it and keeps the step's explanation behind "Why this step?"
  "steps": [
    { "kind": "type", "file": "src/calc.cs", "title": "…", "explanation": "…", "code": "…",
      "done": false, "skipped": false }
  ],
  "progress": 12,                   // current "type" step: characters of `code` already typed correctly
  "accepted": 0,                    // current "type" step: characters (no whitespace) Tab filled in; they don't count
                                    // for the typing speed
  "error": false,                   // current "type" step: the last typed character is wrong
  "wrongPlace": false,              // current "delete_code" step: something outside the marked code changed
  "canResume": false,               // phase "stopped": the plan can go on where it was stopped (`resume`)
  "result": { "secs": 412, "errors": 3, "skipped": 1, "wpm": 54, "prev": { "secs": 430, "errors": 6, "wpm": 44 } }   // only when phase is "finished"; prev is present when replaying a plan from history
}
```
`kind` is one of `type`, `delete_code`, `create_file`, `delete_file`, `run`. A `run` step has no `file`; its `code` is
one single-line command. Neither the panel nor a host ever runs it: the user does, in a terminal of their own.

### `lineExplanation` — the answer to `explainLine`
```json
{ "type": "lineExplanation", "stepIdx": 3, "line": "const s = [...items].sort();",
  "status": "ready",                // "loading" | "ready" | "error"
  "text": "…",                      // "ready": plain text
  "message": "…" }                  // "error": why there is no answer
```
The line is the one to type next in the current `type` step. The host asks the model with the saved API key, or, without
one, a connected agent's own command: the running plan's agent, else the first one the user connected (`pick`, `command`
and `answer` in `shared/testcases/explain.json`). It sends the step, not the file (`shared/prompts/explain.md`), from the
empty folder `~/.ghost-coder/ask`, with the agent's tools turned off: Claude Code `--tools ""`, Gemini CLI a deny-all
policy, Antigravity CLI deny rules for this run; Codex keeps a few harmless ones, without a shell and in its read-only
sandbox. The question is taken out of Antigravity CLI's list of conversations again; that CLI's own log of it
(`~/.gemini/antigravity-cli/brain`) and Gemini CLI's session file stay. No answer in 90 seconds is an error. The same line is asked only once. The panel drops an answer for another step.

### `stats` — after `ready`, after every session is saved, and when the panel becomes visible again
The user's own typing from `~/.ghost-coder/stats.json` (shared by all editors; see `shared/README.md`).
`today` and `week` (the last 7 days, today included) have the same fields:
```json
{
  "type": "stats",
  "today": { "sessions": 2, "finished": 1, "stopped": 1, "steps": 3, "skippedSteps": 1,
             "chars": 40, "lines": 2, "mistakes": 0, "activeSeconds": 25,
             "agents": { "api": 2 },      // sessions per plan source
             "accuracy": 100 },            // % of chars / (chars + mistakes); null when nothing typed
  "week": { "…": "…" },
  "daily": [ { "day": "2026-10-15", "chars": 0, "accuracy": null } ], // 7 days oldest -> today (sparkline)
  "streak": 2                              // days in a row with typed code (today may still be empty)
}
```
`chars` excludes whitespace and what a skip or Tab filled in. The panel shows nothing until the first `stats`.

### `skins` — after `ready`, when the panel becomes visible again, and when a skin file or the setting changes
Ghost's skins: the built-in ones (`shared/skins`, the default `classic` first) and the user's own
(`~/.ghost-coder/skins`, one with a built-in id replaces it). The host only lists the files; the panel parses
`text` with `Ghost.parseSkin` (format: `shared/skins/README.md`) and shows a broken file as a disabled card.
`selected` comes from `~/.ghost-coder/settings.json` (`"skin"`), shared by all editors.
```json
{
  "type": "skins",
  "skins": [
    { "id": "classic", "text": "---\nname: Classic\n---\n", "user": false },
    { "id": "mine", "error": "larger than 8192 bytes", "user": true }
  ],
  "selected": "classic",
  "theme": "cyberpunk",
  "sky": "auto",
  "lang": "en"
}
```
`theme` is the panel's colour theme from the same file (`"theme"`), or null for the default. The host only checks it is
a valid id; the panel knows the themes (`auto` "Match editor" default — inheriting `--vscode-*` tokens in the VS Code/Antigravity family and `hostTheme` tokens pushed by Visual Studio 2026 via `VSColorTheme` — plus `oled`, `cyberpunk`, `light`, `voltage`, `paper`, `aurora`, `sakura`, `lofi`) and falls back to the default for any
other value.

### `hostTheme` — sent by hosts without `--vscode-*` CSS variables (Visual Studio 2026) when the IDE theme changes (also attached as `host.hostTheme`)
```json
{
  "type": "hostTheme",
  "theme": {
    "light": false,
    "bg": "#1f1f1f",
    "card": "#262626",
    "cardOn": "#30343a",
    "input": "#181818",
    "line": "rgba(255,255,255,0.08)",
    "edge": "rgba(255,255,255,0.16)",
    "track": "rgba(255,255,255,0.12)",
    "text": "#d6d6d6",
    "muted": "#9a9a9a",
    "dim": "#6e6e6e",
    "bright": "#f3f3f3",
    "accent": "#4c8bf5",
    "accentHover": "#5c97f8",
    "onAccent": "#ffffff",
    "focus": "#4c8bf5"
  }
}
```

### `agents` — after `ready`, when the panel becomes visible again, and after every `connectAgent` / `disconnectAgent`
Which coding agents have Ghost Coder's bridge as their `ghost-coder` MCP server. Optional: a host that can't
change agent configs never sends it, and the panel then hides the section. Visual Studio and the VS Code family
send it (in Cursor, Cursor Agent itself keeps its own `~/.cursor/mcp.json` entry and is not in the list). Outside
Cursor, `connectAgent` also turns the editor's agent server on (`ghostCoder.externalAgents`).
```json
{
  "type": "agents",
  "agents": [
    { "id": "claude", "name": "Claude Code", "state": "connected", "file": "C:\\Users\\me\\.claude.json" },
    { "id": "codex", "name": "Codex", "state": "off", "file": "…\\.codex\\config.toml",
      "error": "config.toml defines ghost-coder in a form Ghost Coder can't edit safely. Change it by hand." }
  ],
  "busy": null                      // id of the agent being changed, or null
}
```
`state`: `connected` (runs our bridge), `off` (no `ghost-coder` server), `different` (a `ghost-coder` server that
runs something else; Connect replaces it), `missing` (agent not found; no button). `error` is the last problem
with that agent, to show next to it.

### `usage` — the plan limits of the agents that have a `ghost-coder` server (state `connected` or `different`)
After `ready`, when the panel becomes visible again and every minute while it is. Optional: without it the panel
shows nothing. The agent whose plan is running comes first, then the agents in the order the user connected them (the
first one connected stays on top).
```json
{
  "type": "usage",
  "agents": [
    { "id": "claude", "name": "Claude Code",
      "session": { "used": 49, "resets": "Oct 21, 6:10pm" },   // the rolling (~5 hour) window, or null
      "week": { "used": 33, "resets": "Oct 27, 8pm" } },       // the weekly window, or null
    { "id": "codex", "name": "Codex", "session": null, "week": { "used": 13, "resetsAt": 1786183973000 } },
    { "id": "agy", "name": "Antigravity CLI", "session": null, "week": null,
      "groups": [                                               // optional: limits shared by a group of models
        { "name": "Gemini models", "session": null, "week": { "used": 100, "resetsAt": 1793040982000 } },
        { "name": "Claude and GPT models", "session": null, "week": { "used": 40, "resetsAt": 1793044304000 } } ] },
    { "id": "gemini", "name": "Gemini CLI", "unavailable": true }
  ]
}
```
`used` is a percentage (0–100). A window says when it resets either as `resetsAt` (ms since the epoch; the panel
formats it) or as `resets` (text as the agent wrote it). `groups`: windows per model group; a group in use shows its
name with its session and week side by side, groups at 0 % fold into one line (the panel warns about them like the
others). With many agents and groups the list scrolls inside the section, under a fixed heading. `unavailable`: the agent has no readable limits (Gemini CLI).
`error`: reading them failed this time.
Sources (the same in both hosts, `shared/testcases/usage.json`): Claude Code = the output of
`claude -p /usage --output-format text --no-session-persistence` (no model call); Codex = the last `rate_limits` in
its newest session log under `~/.codex/sessions` (a window whose reset time has passed counts as 0 %); Antigravity
CLI and Antigravity = `agy -p /usage --output-format json` (no model call; `command.data.groups[].buckets[]`:
used = 100 × (1 − `remaining_fraction`), `window` "weekly" is the week and any other the session, `reset_time` in
ISO 8601; one account, so it runs once for both).

### `history` — recent plans, after `ready`, when the panel becomes visible again and after a session ends
The plans of ended sessions, newest first, from `~/.ghost-coder/history.json` (shared by both editors, the newest 30;
rules in `shared/testcases/history.json`).
```json
{
  "type": "history",
  "plans": [
    { "id": "9f2c…", "at": 1790000000000, "task": "sort the scores", "summary": "Adds a sort helper.",
      "agent": "Claude Code", "outcome": "finished", "steps": 3, "done": 3,
      "runs": 2,                                  // how many times it was typed to the end (a plan started again keeps its entry)
      "project": "gc-deneme",                 // the project folder's name
      "here": true }                          // its project is open in this window: it can be started again here
  ]
}
```

### `mistakes` — the lines the user mistyped: after `ready`, when the panel becomes visible again and when the list changes
From `~/.ghost-coder/mistakes.json` (shared by both editors, the newest 200; rules in `shared/testcases/mistakes.json`).
`total` counts all of them, `lines` are the worst three. The panel shows nothing while there are none.
```json
{ "type": "mistakes", "total": 12, "lines": [ { "line": "return a - b;", "file": "app.js", "count": 4 } ] }
```

### `copied` — the answer to `copyPath`
```json
{ "type": "copied", "ok": true }
```

### `error` — a problem the user should see (e.g. the plan could not be generated or replayed)
```json
{
  "type": "error",
  "message": "Set your Anthropic API key first.",
  "details": ["anchor not found in a.js"],                           // optional: extra mismatch reasons
  "replayFix": { "id": "9f2c…", "files": ["a.js"], "canGitReset": true } // optional: allows confirmed git reset & retry
}
```

### `focusTask` — put the cursor in the task box (Ctrl+Alt+G)
```json
{ "type": "focusTask" }
```

## Panel → editor

| `type` | Extra fields | Meaning |
|---|---|---|
| `ready` | | The panel loaded; send `host` and `state`. |
| `generate` | `task` | Ask the model for a plan for this task and start it. |
| `cancel` | | Cancel the plan request in progress. |
| `skip` | | Do the current step for the user (never deletes files). |
| `stop` | | Stop the session. |
| `prev` | | Go back to the previous step (what was typed in it is taken out again). |
| `resume` | | Continue the stopped session where it was stopped (only if `canResume`). |
| `resumePlan` | `id` | Continue that stopped recent plan from its first unfinished step (only if `here`). A plan that no longer fits is answered with `error`. |
| `explainLine` | | Explain the line to type next; answered with `lineExplanation`. |
| `mode` | | Cycle the hint mode (line → word → off). |
| `setGhostMode` | `mode` | Pick the hint mode (`line` / `word` / `off`): for the running session and as the default for the next ones. |
| `setTabAccept` | `mode` | What Tab completes: `line` / `word` / `off`. |
| `check` | | The user says the current file step is done: check the file system now. For a `run` step their word is enough. |
| `focusEditor` | | Bring the current step's file to the front. |
| `copyPath` | | Copy the current step's file path, or a `run` step's command. Answered with `copied`. |
| `openTerminal` | | Bring the editor's terminal to the front, without typing anything into it (only if `features.terminal`). |
| `practice` | | Start a session with the user's worst mistyped lines, in an empty file under `~/.ghost-coder/practice`. It is no recent plan and agents are not told about it. |
| `clearMistakes` | | After confirmation in a modal dialog, forget every mistyped line. |
| `sharePlan` | `id` | Save that recent plan as a `*.ghostplan.json` file where the user picks (only if `features.planFiles`). Ask first when it has code for a file that usually holds passwords. |
| `openPlanFile` | | Let the user pick a plan file, check it like an agent's plan, show its files and commands in a modal dialog and start it (only if `features.planFiles`). |
| `reveal` | | Show the current step's file in the file tree (only if `features.reveal`). |
| `saveApiKey` | `key` | Store the API key (empty string removes it). |
| `setDisableConflicting` | `value` | Turn the conflicting-features switch on or off. |
| `setEditorGuide` | `value` | Turn the guide in the editor on or off (only if the host sent `editorGuide`). |
| `setShareMistakes` | `value` | Tell agents which lines of their plan were mistyped, or not (only if the host sent `shareMistakes`). |
| `setSaveAfterEveryLine` | `value` | Save after every correctly typed line on or off. |
| `setRecallMode` | `value` | Recall mode on or off (only if the host sent `recallMode`). |
| `listModels` | | Ask for the models of the API key (only if the host sent `model`); answered with `models`. |
| `setModel` | `id` | The model Generate plan asks. When the new model does not take the current effort the panel also sends `setEffort` with an empty value. |
| `setEffort` | `value` | The effort level, or empty for the model's own default. |
| `setOpenOnStartup` | `value` | Open the panel when the editor starts, or not (only if the host sent `openOnStartup`). |
| `setAlwaysOnTop` | `value` | Keep the panel's window above other apps, or only above the editor (only if the host sent `alwaysOnTop`). |
| `setSkin` | `id` | Save the chosen skin in `~/.ghost-coder/settings.json` (the panel already shows it). |
| `openSkinsFolder` | | Open `~/.ghost-coder/skins` (created with its README if missing) in the file manager. |
| `connectAgent` | `id` | Add (or replace) the `ghost-coder` server in that agent's config; answer with `agents`. |
| `disconnectAgent` | `id` | Remove only our `ghost-coder` server from that agent's config; answer with `agents`. |
| `setTheme` | `id` | Save the chosen theme in `~/.ghost-coder/settings.json` (`"theme"`; the panel already shows it). |
| `setSky` | `id` | Save the chosen hero background scene in `~/.ghost-coder/settings.json` (`"sky"`: `auto` theme default, `none`, or any theme scene id; the panel already shows it). |
| `setLang` | `id` | Save the panel UI language (`"en"` or `"tr"`) in `~/.ghost-coder/settings.json` (`"lang"`). |
| `resizeWindow` | `height`, `width`, `mainHeight`?, `sideHeight`? | The content's size in CSS px: size the window to it (only if `features.window`). With the settings open the panel asks for the main column, a gap (8) and the settings column on its right; the left edge (the main view) should stay where it is. Then `mainHeight` / `sideHeight` are the two cards' own heights (`height` is the taller): a host can shape the window like the two cards (rounded, 8px radius, nothing in the gap or under the shorter card) so the main view does not look bigger. |
| `dragWindow` | | The left button went down on the header: start moving the window (only if `features.window`). |
| `closeWindow` | | Hide the window; it keeps its state (only if `features.window`). |
| `usageWarning` | `message` | A plan limit reached 90 % (once per window until it resets; the panel shows it as a banner too): show it where the user sees it while the panel is hidden (VS Code: a notification, Visual Studio: the status bar). |
| `replay` | `id` | Start that recent plan again from the first step (only if `here`). The host checks it against the files as an agent's plan is checked; if it no longer fits (its changes are still there), answer with `error` (and optional `replayFix` when git can reset the plan's files). |
| `replayReset` | `id` | After explicit user confirmation in a modal dialog, copy the plan's changed files to `~/.ghost-coder/backups/<time>`, revert only its tracked files via git and remove any untracked `create_file` targets, then replay the plan. |
| `checkUpdates` | | Ask GitHub Releases whether a newer build exists (the VS Code family installs it when `autoUpdate` is on). Answered with `update`. |
| `installUpdate` | | Download the newer version and install it (Visual Studio: open its installer). Answered with `update`. |
| `setAutoUpdate` | `value` | Look for new versions automatically, or not (only if the host sent `autoUpdate`). |
| `openUpdate` | `url` | Open that release page in the browser (only https://github.com/Ozcanserifoglu/ghost-coder/…). |
