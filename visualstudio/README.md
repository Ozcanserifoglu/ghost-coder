# Ghost Coder for Microsoft Visual Studio 2026

**AI finds the solution, you do the work:** Type the code yourself with ghost-text guidance directly inside Visual Studio 2026, and create/delete files and delete code yourself. Works seamlessly with local AI coding agents (Antigravity, Cursor Agent, Claude) via the Model Context Protocol (MCP) or directly via Anthropic API.

---

## Architecture Overview

Ghost Coder has been ported from the original VS Code extension (0.6.1) to a native, high-performance C# / WPF / Visual Studio SDK extension:

```
GhostCoder/
├── GhostCoder.Core/                     # Pure, testable business logic
│   ├── Matcher/                         # CodeMatcher: indentation tolerance, outside-in brackets, YAML sensitivity
│   ├── Models/                          # Plan, PlanStep, MatchResult, SessionState
│   ├── Planning/                        # PlanValidator (virtual file simulation), PlanNormalizer, LlmClient
│   ├── Mcp/                             # McpServer (HTTP POST loopback JSON-RPC 2.0 with token authentication)
│   ├── Security/                        # PathValidator (traversal protection), SecureSecretStore (Windows DPAPI)
│   └── Session/                         # GhostSession state machine and step coordination
│
├── GhostCoder/                          # Visual Studio 2026 VSIX Extension Project (net472)
│   ├── Editor/                          # IWpfTextViewCreationListener, GhostAdornment (IAdornmentLayer)
│   ├── Services/                        # VsEditorHost (DTE2, IVsTextManager, IVsStatusbar)
│   ├── UI/                              # GhostCoderWindow (floating window), GhostCoderPanel (WebView2 host)
│   ├── GhostCoderPackage.vsct           # Menu commands and keyboard shortcuts
│   ├── GhostCoderPackage.cs             # AsyncPackage lifecycle & MCP server runner
│   └── source.extension.vsixmanifest    # VS 2026 / 17.14+ VSIX manifest
│
└── GhostCoder.Tests/                    # Automated Unit Tests (net8.0 MSTest)
    ├── MatcherTests.cs                  # Basic match, whitespace tolerance, YAML, outside-in bracket tests
    ├── ValidationTests.cs               # Virtual file simulation, delete_code matching, directory traversal checks
    ├── McpServerTests.cs                # Live HTTP JSON-RPC 2.0 initialize, tools/list, tools/call
    └── SessionTests.cs                  # Session flow, typing advancement, skip step safety
```

---

## Core Features Preserved

1. **AI Code Plans**: Supports `type`, `delete_code`, `create_file`, `delete_file` and `run` steps. A `run` step only shows its command: you run it in a terminal and click "Done, I ran it".
2. **Interactive Ghost Text**: Rendered at the caret or bracket hole position with low-contrast styling on Visual Studio's `IAdornmentLayer`.
3. **Outside-In Bracket Typing**: Experience typing outer structures first (`foo() {}`), then pressing left arrow `←` to fill inner arguments, or choose linear left-to-right typing.
4. **Code Deletion Strikethrough**: Code to delete is highlighted in translucent red with strikethrough. Once all of it is deleted, the editor automatically transitions to the next step.
5. **Panel Window & Statusbar**:
   - A small borderless window floating over Visual Studio (drag it by its header, its height follows the content) showing progress, the current step's code, details and settings. It runs the same web panel as VS Code (`shared/panel`).
   - Status bar integration updating progress on `IVsStatusbar`.
6. **Safety First**:
   - Files are never deleted automatically without user confirmation. Skip step refuses to delete files on disk.
   - `PathValidator` ensures AI-generated plans cannot access or modify files outside the project/solution root.
   - API keys are encrypted with Windows DPAPI (`ProtectedData.Protect`).
7. **No clashes with Visual Studio's own assistance**: while a session runs, IntelliSense completion, parameter info, inline suggestions (IntelliCode / GitHub Copilot gray text) and automatic brace completion are turned off, and restored when the session ends (same as the VS Code extension's `disableConflictingFeatures`). Toggle it with the checkbox in the Ghost Coder panel.
8. **Save after every line**: while a session runs, the file is saved after each correctly typed line and when a type or delete step completes (same as the VS Code extension's `saveAfterEveryLine`). Toggle it in the Ghost Coder panel (Settings → Editor).
9. **Guide in the editor**: the step's title with **Why?**, **Back**, **Skip** and **Hint** above its first line, a small ghost in the indicator margin, and the step's explanation when you hover its code. Turn it off in the panel (Settings → Editor).
10. **Model Context Protocol (MCP)**:
   - Built-in loopback HTTP JSON-RPC 2.0 server (`127.0.0.1:<port>/mcp/<token>`).
   - Registers with `~/.ghost-coder/windows/vs_<pid>.json` so external agents (Cursor, Antigravity, Claude Code) can discover Visual Studio and send plans via `ghost_coder_start` and query progress via `ghost_coder_status`.

---

## Keyboard Shortcuts

| Shortcut | Command | Action |
|---|---|---|
| `Ctrl+Alt+G` | `Ghost Coder: Start Session` | Opens the panel with the task box focused; `Ctrl+Enter` generates the plan (needs an Anthropic API key, saved encrypted from the panel) |
| `Tab` | | Fills in the rest of the ghost line (or the next word, or nothing: panel settings → Editor) |
| `Ctrl+Alt+.` | `Ghost Coder: Skip Step` | Types or deletes code for you (never deletes files) |
| `Ctrl+Alt+H` | `Ghost Coder: Toggle Hint Mode` | Cycles hint mode: line → word → off |

---

## Updates

When Visual Studio starts, Ghost Coder looks for a newer release and shows a banner in the panel. **Install** downloads it, checks its SHA-256 and opens the installer; close Visual Studio to finish. Turn the check off in the panel (Settings → Editor).

---

## Building and Testing

### 1. Run All Unit Tests
```powershell
dotnet test
```
They cover the matcher, plan validation, path safety, the MCP server and bridge, sessions, statistics and updates, and run the cases shared with the VS Code extension (`shared/testcases`).

### 2. Build the VSIX Package
```powershell
msbuild GhostCoder\GhostCoder.csproj -restore -p:Configuration=Release   # VS 2026 Developer PowerShell
```
Output: `GhostCoder\bin\Release\net472\GhostCoder.vsix` (*.vsix files are git-ignored; ship them as release assets).

---

## Installation in Visual Studio 2026

1. Close all running instances of Visual Studio.
2. Double-click the built `GhostCoder.vsix` (or run `VSIXInstaller.exe GhostCoder.vsix`).
3. Follow the VSIX installer prompt to install into **Microsoft Visual Studio 2026 (v18 / v17.14)**.
4. Launch Visual Studio, open any solution, and access Ghost Coder via:
   - **Tools → Ghost Coder: Open Panel**
   - Or press **Ctrl+Alt+G**.
