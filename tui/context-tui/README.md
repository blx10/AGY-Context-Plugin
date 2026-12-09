# Context TUI Plugin for Antigravity CLI (`agy`)

Full feature-parity Terminal UI & CLI companion to the AGY Context GUI sidecar plugin — zero external dependencies, 100% local.

## Features

- **Live Context Usage**: Stacked Bar & 10×10 Grid views (`v` to toggle), `% used`, `used / limit`, session cost & compaction pills.
- **Live Account Quota**: Reads `agy usage --json` for real-time `5h` and `Weekly` remaining quota bars per model group (`r` to refresh).
- **Efficiency & Cache KPIs**: Cache hit %, context left + estimated turns remaining, `0-100` efficiency score, and estimated USD saved via prompt caching.
- **Guidance & History**: Real-time warnings/tips when context or overhead grows, with per-conversation disk-persisted history (`h` to toggle).
- **12-Category Breakdown**: Messages, Agent responses (expandable Replies + Thinking), Tool calls (expandable Outputs + Args), MCP tools, System tools, System prompt, Rules & memory, Skills, MCP instructions, Custom agents, System messages, Checkpoint buffer, plus deferred chips.
- **All 10 Drill-Down Sections** (`1`-`9`, `0`, `a` for all):
  1. Agent & model usage
  2. Total cost (`This conv` / `30 days` / `All time`, shared SQLite store with GUI plugin)
  3. Caveman savings
  4. Tool calls
  5. MCP tools
  6. Rules & memory
  7. Skills
  8. Agents & subagents
  9. Artifacts
  0. Context growth (Unicode sparkline + turn bars)
- **Conversation Switcher (`c`)**: Browse and switch between recent CLI and App conversations without leaving the TUI.
- **Native `agy` CLI `statusLine` support**: `--statusline` mode renders a 1-line live summary below the `agy` prompt.

## Install

```bash
agy plugin install ./tui/context-tui
```

Or copy `tui/context-tui` manually to `~/.gemini/config/plugins/context-tui`.

## Usage

- Inside `agy` CLI chat: type `/context-tui`
- Interactive live dashboard (in a terminal or tmux split):
  ```bash
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs
  ```
- One-shot snapshot / compact / JSON / list:
  ```bash
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --once --all
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --compact
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --json
  node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --list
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
