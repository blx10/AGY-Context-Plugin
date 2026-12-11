# AGY Context Plugin (GUI & TUI)

See how much of your Antigravity context window, prompt cache, API-equivalent cost, and live account quota each conversation uses — in **both** the **Antigravity App (GUI)** and **Antigravity CLI (TUI)**, with zero extra AI calls.

<img src="gui/context/assets/preview.jpg" alt="Context panel preview" width="360">

## Repository Layout

```text
├── gui/context/        # Antigravity App (GUI) plugin — native Aux Pane sidecar + /context skill
└── tui/context-tui/    # Antigravity CLI (TUI) plugin — interactive terminal dashboard, /context-tui skill & statusLine
```

Both plugins are self-contained, zero-dependency Node.js bundles and share the same local SQLite history database (`usage_history.sqlite`).

## Feature Parity (GUI & TUI)

- **Live context usage**: Switch between a stacked usage bar and a 10×10 proportional grid to see how messages, agent responses (replies + reasoning), tool calls (outputs + args), MCP tools, rules, and skills fill your window.
- **Live account quota**: Pulls real-time `5h` and `Weekly` remaining quota per model group directly from `agy usage --json`.
- **Cache hit & efficiency**: Tracks last-turn and session cache hit %, remaining headroom + estimated turns left, `0–100` efficiency score, and estimated USD saved via prompt caching.
- **Usage & cost history**: Check API-equivalent USD cost for **This conv**, **30 days**, or **All time**, broken down by model (stored locally in SQLite).
- **Caveman savings**: Automatically estimates gross & net token/USD savings when Caveman mode is active.
- **Helpful tips & history**: Actionable guidance when context or overhead spikes, with persistent per-conversation history.
- **Full drill-downs**: Inspect Agent & model usage, Total cost, Caveman savings, Tool calls, MCP tools, Rules & memory, Skills, Agents & subagents, Artifacts, and Context growth sparkline.
- **Automatic GitHub updates**: Checks `blx10/AGY-Context-Plugin` on GitHub on every load and automatically downloads & installs newer versions in place (set `AGY_CONTEXT_NO_AUTO_UPDATE=1` or `--no-auto-update` to disable).
- **100% local telemetry**: Reads local Antigravity transcripts and databases on your machine — no conversation data is ever sent anywhere (only `plugin.json` / release tarball is fetched from GitHub for updates).

## Install

### 1. GUI Plugin (Antigravity App)

1. Clone or download this repository.
2. Copy `gui/context` to your Antigravity plugins directory:
   - **macOS / Linux:** `~/.gemini/config/plugins/context`
   - **Windows:** `%USERPROFILE%\.gemini\config\plugins\context`
3. Restart Antigravity and type `/context` (or use the side panel `+` button).

### 2. TUI Plugin (Antigravity CLI — `agy`)

1. Install directly with `agy`:
   ```bash
   agy plugin install ./tui/context-tui
   ```
   Or copy `tui/context-tui` to `~/.gemini/config/plugins/context-tui`.
2. Use inside `agy` CLI chat via `/context-tui`.
3. Run the live interactive terminal dashboard (e.g. in a split pane / tmux):
   ```bash
   node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs
   ```
   Interactive keys: `v` Bar/Grid · `p` Conv/30d/All · `e` Expand sub-rows · `h` Guidance history · `1-9,0` / `a` Drill-downs · `c` Switch conversation · `r` Refresh · `q` Quit.
4. *(Optional)* Add live context metrics to the `agy` CLI status bar in `~/.gemini/antigravity-cli/settings.json`:
   ```json
   {
     "statusLine": {
       "command": "node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --statusline",
       "stack_with_default": true
     }
   }
   ```

## Credits

Based on the original **[agy-context](https://github.com/ahmetdotsh/agy-context)** plugin created by **[@ahmetdotsh](https://github.com/ahmetdotsh)**.

## License

[MIT](gui/context/LICENSE)
