---
name: context-tui
description: Inspect live context window usage, prompt cache efficiency, API-equivalent cost (this conv / 30d / all time), Caveman savings, live agy quota, and category token breakdown in the Antigravity CLI (TUI). Use when the user runs /context-tui or asks to inspect context usage in the terminal.
---

# Context TUI

Inspect live context window usage, prompt cache efficiency, model costs, Caveman savings, and live Antigravity quotas directly in the terminal at zero extra AI API cost.

## Instructions

1. Locate the `context-tui.mjs` binary in order:
   - `~/.gemini/config/plugins/context-tui/bin/context-tui.mjs`
   - `.agents/plugins/context-tui/bin/context-tui.mjs` (workspace install)
   - `./tui/context-tui/bin/context-tui.mjs` (repo checkout)
2. Run it via `run_command` for the current conversation (pass `--conv <conversation-id>` if known from `<user_information>`):
   - Default `/context-tui`: `node <bin> --once --no-color` (or `--compact --no-color` if the user asked for a brief summary)
   - If the user asked for all details / drill-downs: add `--all --expand --history`
   - If the user asked for 10x10 grid view: add `--view grid`
   - If the user asked for 30-day or all-time cost: add `--period 30d` or `--period all`
   - If the user asked for JSON: add `--json`
3. Present the output clearly in a fenced code block so alignment stays intact.
4. Also mention that for a live auto-refreshing full-screen terminal dashboard (with keyboard toggles `v` bar/grid, `p` period, `e` expand, `h` history, `1-9/0` sections, `c` switch conversation, `r` refresh), they can run in a split terminal:
   ```bash
   node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --watch
   ```
5. If the user asks to add live context metrics to the `agy` CLI status bar, show them the `statusLine` snippet for `~/.gemini/antigravity-cli/settings.json`:
   ```json
   {
     "statusLine": {
       "command": "node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --statusline",
       "stack_with_default": true
     }
   }
   ```
