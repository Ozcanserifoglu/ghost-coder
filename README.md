![Ghost Coder: the AI finds the solution, you type the code](docs/banner.png)

# Ghost Coder

The AI finds the solution, **you type the code.**

Works in **VS Code, Cursor, Antigravity** (and other VS Code based editors) and **Visual Studio 2026**. The plan comes from your coding agent (Cursor Agent, Claude Code, Codex, Gemini CLI, Antigravity) or from your own Anthropic API key.

**[⬇ Latest release](https://github.com/Ozcanserifoglu/ghost-coder/releases/latest)**

<p align="center">
  <img src="docs/screenshot-vscode.png" width="100%" alt="Ghost Coder in VS Code: the next piece of code as ghost text in the editor, and the panel with the step, its explanation, the full code, typing stats and plan limits" />
</p>

<details>
<summary><b>More screenshots</b></summary>

<p align="center">
  <img src="docs/screenshot-antigravity.png" width="100%" alt="Ghost Coder in Antigravity: ghost text in the editor and the panel under the Agent chat" />
  <br/>Antigravity: the panel sits under the Agent chat
</p>

| | |
|:---:|:---:|
| <img src="docs/screenshot-vs2026.png" alt="Visual Studio 2026: the floating Ghost Coder widget during a session" /> | <img src="docs/screenshot-home.png" width="300" alt="The panel between sessions: typing stats, recent plans with Again, and the plan limits of the connected agents" /> |
| Visual Studio 2026: a floating widget | Typing stats, recent plans, plan limits |
| <img src="docs/screenshot-themes.png" alt="The panel in nine themes: Match editor, OLED black, Cyberpunk, Light, Voltage, Paper, Aurora, Sakura and Lofi desk" /> | <img src="docs/screenshot-settings.png" alt="Settings: connect agents, themes, background scenes and ghost skins" /> |
| Nine themes: Match editor (default), OLED black, Cyberpunk, Light, Voltage, Paper, Aurora, Sakura, Lofi desk | Settings: agents, themes, background scenes, skins |

</details>

Ask Cursor Agent for a change as usual. The agent works out the solution and splits it into small steps in the order a developer would actually write it (imports first, then the function skeleton, then the body...). The next piece of code appears in the editor as faint ghost text and advances as you type. Type something wrong and it's highlighted in red right away, along with what was expected. The side panel shows each step's explanation and the full code the AI wrote.

## Installation

Every [release](https://github.com/Ozcanserifoglu/ghost-coder/releases/latest) has two files:

| Editor | File | Install |
|---|---|---|
| VS Code, Cursor, Antigravity, Windsurf | `ghost-coder-<version>.vsix` | `Ctrl+Shift+P` → **Extensions: Install from VSIX...** |
| Visual Studio 2026 | `GhostCoder-VS2026-<version>.vsix` | Close Visual Studio, then double-click the file |

**VS Code, Antigravity and other editors (not Cursor):** agent mode is off by default there. Run **Ghost Coder: Toggle agent mode** (`Ctrl+Shift+P`), then in the Ghost Coder panel open settings (⚙) → **Agents** and click **Connect** next to the agent you use (Claude Code, Codex, Gemini CLI, Antigravity, Antigravity CLI). Restart that agent. Ghost Coder only adds its own `ghost-coder` entry to the agent's config, after a backup; **Disconnect** removes it.

**Visual Studio 2026:** **Tools → Ghost Coder: Open Panel**, then the same **Agents** → **Connect**. See [visualstudio/README.md](visualstudio/README.md).

**Cursor:**

1. Download `ghost-coder-<version>.vsix` (or build it, see [Development](#development)).
2. In Cursor, press `Ctrl+Shift+P` (Mac: `Cmd+Shift+P`) → **Extensions: Install from VSIX...** → pick the file.
   (Or drag the file into the Extensions panel.)
3. Reload: `Ctrl+Shift+P` → **Developer: Reload Window**.
4. You should see **👁 Ghost Agent** in the status bar (bottom right). That means agent mode is on.
5. The first time, Ghost Coder asks to **connect to Cursor Agent**. Click **Connect**: this adds a `ghost-coder` server to `~/.cursor/mcp.json` (your other servers are left alone). Then check Cursor Settings → MCP: `ghost-coder` should be on (green).

No API key needed: Cursor's own agent (with whichever model you picked) finds the solution.

## Usage with Cursor Agent

1. Open Cursor's chat panel and switch to **Agent** mode.
2. Ask for what you want as usual: "add a function that sorts this list by date".
3. The agent reads files and works out the solution as usual, but doesn't touch your files. It sends the plan to Ghost Coder through the `ghost_coder_start` tool (it may ask you to approve the tool call the first time).
4. The editor opens and the next piece of code shows up as ghost text. You type it.
5. When you're done, tell the agent "done". It can check the status, run the tests or the build, and send another plan if something needs fixing.

Want the agent to work normally (editing files itself)? Click **Ghost Agent** in the status bar to turn agent mode off. Click again to turn it back on. Turning it off also stops a running Ghost session.

If the agent sends a new plan while you are still typing one, the running plan stays. VS Code, Cursor and Antigravity ask whether to replace it; in Visual Studio, stop the running plan first and ask the agent again.

Every plan from the agent is first checked against your real files (does the code to delete exist, can the anchor line be found, does the file exist...). If something's off, the plan goes back to the agent to fix before it ever reaches you.

## Usage without the agent (your own API key)

`Ctrl+Alt+G` (Mac: `Cmd+Alt+G`) → describe what you want. The first time, it asks for an Anthropic API key (console.anthropic.com). This mode also works in plain VS Code.

A plan from this mode is checked against your files too. If it doesn't fit, the model gets one chance to correct it.

The request contains your current file, your project's file list and your other open files. Files that usually hold passwords or keys (`.env`, `*.pem`, `credentials.json`...) are left out by name, and if one of them is the current file, Ghost Coder asks first. A key inside an ordinary source file is not detected.

In the panel (settings → Editor) pick the **model** from the ones your key can use. If that model supports effort levels, pick the **effort** too, from low to max. Automatic effort sends nothing, so the model keeps its own default. This only applies to Generate plan: agents such as Claude Code keep using their own model. It works the same in VS Code and in Visual Studio.

## Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Alt+G` | Start a new session with your API key |
| `Tab` | Fill in the rest of the ghost line. Panel settings → Editor changes it to the next word, or turns it off. Code filled in by Tab doesn't count in your typing stats |
| `Ctrl+Alt+,` | Go back one step (VS Code, Cursor, Antigravity; in the panel everywhere) |
| `Ctrl+Alt+.` | Stuck? Do this step for me (except deleting files) |
| `Ctrl+Alt+H` | Hint mode: line → word → off |

Click `Ghost 2/5 · 40%` in the status bar to open the panel. **Hide code** in the panel blurs the code (hover to reveal), handy for testing yourself.

**Explain this line** (under the step in the panel, or **Ghost Coder: Explain this line** in the VS Code family) explains the line you are about to type and, if you made a mistake, what is wrong with it. It uses your API key. Without a key it asks a connected agent: the one that made the running plan, or else the first one you connected. Claude Code, Codex, Gemini CLI and Antigravity CLI can answer (the Antigravity editor through its CLI, if that is installed). The question counts towards that key or plan. It sends the step, not your file, and the agent can't run commands or edit files for it. An agent takes longer than the API, up to about 15 seconds with Antigravity CLI.

**Resume** continues a stopped plan from the step you were on, right after stopping or later from the recent plans.

**Again** starts a recent plan from the beginning. If its changes are still in your files, **Reset files & retry** undoes them with git after asking. That also undoes other uncommitted changes in the same files, so a copy of each file goes to `~/.ghost-coder/backups` first.

**Recall mode** (panel settings → Editor, off by default): start a recent plan again with **Again** and the hints fade with every run (the next word, then only mistakes), so you end up writing it from memory. It never shows more than the hint mode you picked, and the step explanation hides behind **Why this step?** during those runs.

**Lines you mistyped** collects the lines you got wrong, and **Practice** gives you the worst ones again in an empty file. A line you type without a mistake leaves the list. The list holds the plan's line and its file name, never what you typed instead, and skips files that usually hold passwords. It stays on your computer in `~/.ghost-coder/mistakes.json`, and **Clear** empties it.

When an agent made the plan, it can also see which of its lines you mistyped once the plan ends, so it can explain them to you. The agent may send them to its own service. Turn that off in panel settings → Editor (`ghostCoder.shareMistakes`).

**Share** saves a recent plan as a `.ghostplan.json` file with its task, steps and code, but no paths from your computer. **Open a plan file** starts one you got from someone else. It is checked against your project first, and you see its files and commands before it starts.

**Save after every line** (panel settings → Editor, on by default): while a session runs, Ghost Coder saves the file each time you finish a correctly typed line (and when a type or delete step completes), so disk and watchers stay in sync without relying on the editor's own auto-save.

## In the editor

Ghost Coder also guides you from the editor itself (turn the guide off in panel settings → Editor, and the status bar with `ghostCoder.statusBar`):

- In VS Code, Cursor and Antigravity the status bar shows "Ghost 2/5 ▰▰▱▱▱ · 43%" and turns red on a mistake. Hover it for the step, its explanation and links to **Skip**, **Hint** and **Stop**. Between sessions it opens the panel.
- A lens above the step has its title, **Why?**, **Skip** and the hint mode, right where you type. A small ghost marks the gutter, and hovering the step's code shows its explanation. Visual Studio 2026 has the same three.
- In VS Code, Cursor and Antigravity the button in the panel title (or **Ghost Coder: Open the panel as a floating window**) opens the panel as a tab and moves it to a window of its own, next to your editor.
- In panel settings → Look, **Match editor** (default) follows your editor's light or dark colours in VS Code, Cursor, Antigravity and Visual Studio 2026. You can also pair it with any **Background scene** (Night sky, Cyberpunk, Daylight, Aurora, etc.) or switch to one of the eight fixed themes.
- A wide, short view (the bottom panel) lays the panel out in two columns, and a finished plan ends with a small summary card.

## Step types: you do all of them

| Step | What you see | What you do |
|---|---|---|
| ✍️ Type code | Ghost text | Type the code |
| ✂️ Delete code | The code to delete, in red with strikethrough | Select it and delete it (e.g. `Ctrl+Shift+K`). Change anything outside the red area and you get a warning that clears once you undo with `Ctrl+Z` |
| 📄 Create file | A notification + the path in the panel | Create it in the Explorer. Use "Copy path" and paste it into New File; missing folders are created too |
| 🗑️ Delete file | A notification + the path in the panel | Delete it in the Explorer |
| ▶ Run command | The command (tests, a build), in a notification and in the panel | Copy it, run it in a terminal, then click "Done, I ran it" |

- **Changing** existing code = delete the old lines, then type the new code in the same place. As soon as the deletion is done, the cursor jumps into the gap.
- Steps are detected automatically: creating/deleting the file, or removing all the red code, moves you to the next step. If detection misses it, there's a "Done, created / Done, deleted" button.
- Stuck? `Ctrl+Alt+.` types, deletes code or creates files for you. **It never deletes files or runs commands for you**; it only skips that step.
- **Ghost Coder never runs a command.** Read it first, as you would with any command from the internet. In VS Code 1.93 or newer the step ends by itself when you run the same command in the integrated terminal and it succeeds.
- The AI also gets your project's file list and the contents of your open tabs, so it can plan changes across files.

## Brackets: outside-in typing

The ghost shows code in the order an experienced developer types it: the outermost structure first, then the inside.

For `await foo(bar(x), y).then(() => { done(); });`:

1. Ghost: `await foo().then();` → you type `await foo()`
2. Press `←` to step inside the parens → ghost: `bar(), y` → you type `bar()`
3. `←` to step inside → `x` → `→` to step out → `, y` → `→` to step out
4. `.then()` → step inside → `() => {}` → step into `{}`, press **Enter** → `done();`

If the cursor is in the wrong place, you'll see **◂ step inside (←)** or **▸ move on (→)** next to it. Closing a bracket and then typing outside it without filling it in is marked as an error.

Typing from left to right is always accepted too. To have the ghost suggest that order, set `ghostCoder.bracketOrder` → `linear`.

## Matching rules

- Indentation, spacing and line-ending differences don't matter (`a+b` = `a + b`).
- A space between two words is required: `returnx` is wrong, `return x` is right.
- Where a space changes the meaning it has to match: inside strings, in CSS (`.a .b` and `.a.b`), in HTML/XML/JSX tags and in shell scripts. In Python and YAML so do line breaks and indentation.
- Every other character must match exactly.

## Good to know

- **Cursor Tab and the suggestion widget are turned off automatically during a session.** Cursor Tab is disabled for the language you're typing in (via the `cursor.cpp.disabledLanguages` setting) and the editor's IntelliSense popup is hidden. Everything goes back exactly as it was when the session ends or is stopped.
- Brackets and quotes the editor closes by itself, and inline suggestions, are also paused during a session and restored afterwards (turn this off with `ghostCoder.disableConflictingFeatures`). If the editor crashes in the middle of a session, the settings come back on the next start.
- During a session the file is saved after each correctly typed line (and when a type or delete step completes). Turn that off with `ghostCoder.saveAfterEveryLine` or the checkbox in panel settings → Editor.
- **Antigravity:** at the start of a step, while the cursor is on an empty line, Antigravity's own `Ctrl+L for Agent` hint can cover the ghost text. It goes away as soon as you type the first character, and the step's code is always in the panel too. (Antigravity hides that hint only for its own suggestions and has no setting for it.)
- **Updates:** Ghost Coder looks for a new release by itself. VS Code, Cursor and Antigravity install it and ask you to reload; Visual Studio shows a banner and waits for you to click **Install**. The download is only installed if its SHA-256 matches the one on the release. Turn it off in panel settings → Editor (`ghostCoder.autoUpdate`).
- Creating/deleting files needs a project folder open in Cursor. With a single file open, that file's folder is used as the root.
- Renaming a file isn't a separate step: if needed it's planned as "create new file + type + delete old file".
- Step explanations are in English by default; change `ghostCoder.explanationLanguage` (e.g. `Turkish`) to get them in another language.
- Model and effort for the API key mode: `ghostCoder.model` (default `claude-sonnet-5-5`) and `ghostCoder.effort` (default empty, the model's own default). The panel sets both.

## Troubleshooting

- **The agent still edits files itself:** `Ctrl+Shift+P` → **Ghost Coder: Write agent rule to this project**. This adds the rule to your project as `.cursor/rules/ghost-coder.mdc`. Also check that the rule shows up under Cursor Settings → Rules. If needed, add "use ghost coder" to your message.
- **The agent says the Ghost Coder tool is unavailable ("server not found", "failed during live tool discovery"):** since 0.6.0 Ghost Coder connects through `~/.cursor/mcp.json` instead of the extension API, because Cursor has a known bug where extension-registered MCP servers are discovered but tool calls fail. Make sure `ghost-coder` is on under Cursor Settings → MCP, run **Ghost Coder: Reconnect agent**, and tell the agent "continue". Hover **Ghost Agent** in the status bar to see how it's connected and when Cursor last called it.
- **The agent can't see the tool:** check that `ghost-coder` is listed and on under Cursor Settings → MCP. If you clicked "Not now" earlier, run **Ghost Coder: Reconnect agent** and choose **Connect**.
- **"Needs authentication / Authenticate":** this was a bug in 0.3.0, fixed in 0.3.1. If an old `ghost-coder` entry is still listed under Cursor Settings → MCP, disable or remove it; the new entry is called `ghostcoder`.
- **Handing off to the agent part way through:** turn Ghost Agent mode off and the running session stops too. If the file is changed in bulk outside Ghost while a session runs (e.g. the agent edited it), the session stops itself so nothing gets mis-marked. To stop manually: **Ghost Coder: Stop**.
- **Multiple Cursor windows:** each window registers itself in `~/.ghost-coder/windows/`, and the bridge sends every plan to the window that has that project open.
- **Diagnostics:** open `View → Output` and pick **Ghost Coder** from the dropdown. It shows what Cursor sent to the server and why an agent's plan was rejected.
- Before uninstalling, turn Ghost Agent mode off so the project rule file (if you wrote one) is removed.

## Development

```bash
npm test                      # unit + end-to-end tests (no dependencies needed)
npx @vscode/vsce package      # builds ghost-coder-<version>.vsix
```
Releases: every push to `main` bumps the version, builds the VSIX and publishes a GitHub Release, with or without a commit prefix. `feat:` makes a minor version, a breaking change a major one, anything else a patch. Only commits with a prefix such as `feat:` or `fix:` show up in the release notes.

| File | What it does |
|---|---|
| `src/extension.js` | Sessions, steps, editor decorations, side panel |
| `src/matcher.js` | Compares typed text with the target code (whitespace rules, outside-in brackets, ghost preview) |
| `src/agent.js` | Cursor Agent integration: MCP tools, plan validation, Cursor rule, mcp.json setup, agent mode toggle |
| `src/bridge.js` | Stdio MCP server Cursor launches from `~/.cursor/mcp.json`; routes calls to the right window |
| `src/mcp.js` | Minimal MCP server with no dependencies (Streamable HTTP, JSON responses) |
| `src/llm.js` | Plan format/rules and the direct Anthropic API call |
| `src/explain.js` | "Explain this line" |
| `src/mistakes.js` | The lines you mistyped, and practising them |
| `src/planfile.js` | Plans as files |
| `src/overrides.js` | Editor settings turned off during a session, shared by all windows |

## License

MIT
