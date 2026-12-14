# Context TUI Plugin for Antigravity CLI (`agy`)

Full feature-parity Terminal UI & CLI companion to the AGY Context GUI sidecar plugin — zero external dependencies, 100% local, sharing the same SQLite history database (`usage_history.sqlite`).

## Features

- **Live Context Usage**: Stacked Bar & 10×10 Grid views (`v` to toggle), `% used`, `used / limit`, session cost & compaction pills.
- **Live Account Quota**: Reads `agy usage --json` for real-time `5h` and `Weekly` remaining quota bars per model group with reset countdowns (`r` to refresh).
- **Efficiency & Cache KPIs**: Cache hit %, context headroom + estimated turns remaining, `0–100` efficiency score, and estimated USD saved via prompt caching.
- **Guidance & History**: Real-time warnings/tips when context or overhead grows, with per-conversation disk-persisted history (`h` to toggle).
- **12-Category Breakdown**: Messages, Agent responses (expandable Replies + Thinking), Tool calls (expandable Outputs + Args), MCP tools, System tools, System prompt, Rules & memory, Skills, MCP instructions, Custom agents, System messages, Checkpoint buffer, plus deferred chips.
- **All 11 Drill-Down Sections** (`1`–`9`, `0`, `f`, `a` for all):
  1. Agent & model usage (including swarm, teamwork & nested subagents)
  2. Total cost (`This conv` / `30 days` / `All time`, Quota vs PAYG, per-account & quota efficiency SQLite store)
  3. Caveman savings (`f` for Handoff savings right below)
  4. Tool calls
  5. MCP tools
  6. Rules & memory
  7. Skills
  8. Agents & subagents
  9. Artifacts
  0. Context growth (Unicode sparkline + turn bars)
- **Conversation Switcher (`c`)**: Browse and switch between recent CLI and App conversations without leaving the TUI.
- **Right-Side Split Pane (`--pane`)**: Launch the live TUI alongside `agy` in tmux, zellij, WezTerm, Kitty, iTerm2, or Terminal.app.
- **Native `agy` CLI 2-Line `statusLine`**: `--statusline` renders a live 2-line summary below the `agy` prompt (add `--single-line` for compact 1-line mode).
- **Auto-Updates**: Checks GitHub (`blx10/AGY-Context-Plugin`) on load (`--check-update`, `--update`, or disable via `--no-auto-update` / `AGY_CONTEXT_NO_AUTO_UPDATE=1`).

## Install

```bash
agy plugin install ./tui/context-tui
```

Or copy `tui/context-tui` manually to `~/.gemini/config/plugins/context-tui`.

*(Recommended)* Install the **Quota-Saver Trio** detected by live TUI advisories:

```bash
# 1. Upfront design clarity (/grill-me — mattpocock/skills)
npx skills add mattpocock/skills --skill grill-me --skill grilling -g

# 2. ~65% leaner replies (/caveman — JuliusBrussee/caveman)
agy plugin install https://github.com/JuliusBrussee/caveman

# 3. 1-turn 80K–120K phase handoff (/handoff — blx10/agy-handoff, credit: u/ChillHeadz)
curl --create-dirs -fsSL https://raw.githubusercontent.com/blx10/agy-handoff/main/skills/handoff/SKILL.md \
  -o ~/.gemini/config/skills/handoff/SKILL.md
```

## Usage

- Inside `agy` CLI chat: type `/context-tui`
- Interactive live dashboard (or right-side split pane):
  ```bash
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --pane
  ```
- One-shot snapshot / compact / JSON / list / update:
  ```bash
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --once --all
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --compact
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --json
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --list
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --update
  ```
- `agy` CLI `statusLine` (`~/.gemini/antigravity-cli/settings.json`):
  ```json
  {
    "statusLine": {
      "command": "node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --statusline",
      "stack_with_default": true
    }
  }
  ```

## License

[MIT](LICENSE)
