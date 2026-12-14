# AGY Context Plugin (GUI & TUI)

Inspect your live Antigravity context window, prompt cache efficiency, real-time account quota, quota burn-rate ETA, API-equivalent cost, and token efficiency across **both** the **Antigravity App (GUI)** and **Antigravity CLI (TUI)** — 100% locally with zero extra LLM calls.

<img src="gui/context/assets/preview.jpg" alt="AGY Context Panel (GUI)" width="380">

## Repository Layout

```text
├── gui/context/        # Antigravity App (GUI) plugin — native Aux Pane sidecar + /context skill
└── tui/context-tui/    # Antigravity CLI (TUI) plugin — interactive terminal dashboard, --pane split, /context-tui & 2-line statusLine
```

Both plugins are self-contained, zero-dependency bundles (Node.js 22+ or Bun) sharing the same local SQLite database (`usage_history.sqlite`).

## Features (GUI & TUI Parity)

- **Live account quota & burn-rate ETA**: Pulls real-time `5h` and `Weekly` remaining quota per model group (Gemini & Claude/GPT) directly from `agy usage --json`, with compact reset countdowns and live burn-rate ETA (`~26m`).
- **Context window gauge & dual views**: Switch between a stacked usage bar and a 10×10 proportional cell grid to see how messages, agent responses (replies + thinking), tool calls (outputs + args), MCP tools, system prompt, rules, and skills fill your compaction limit (`256k`, `512k`, `1M`).
- **Session KPIs & Quota-Saver Trio guidance**: Tracks last-turn & session cache hit %, session quota/USD cost, `0–100` efficiency score, remaining headroom, and token-aware guidance (`80K–120K` phase-end sweet spot, `120K–200K` mid-task finish window, `200K+` compounding quota burn & context-rot alert — replacing naive `70%` fullness rules on `512K`/`1M` windows) with live detection & recommendations for **`/grill-me`**, **`/caveman`**, and **`/handoff`**.
- **Tabbed GUI workbench**: Organized into **Breakdown**, **Cost**, **Tools**, and **Inspections** tabs for fast scanning without clutter.
- **Usage, cost & PAYG tracking**: Inspect usage across **Conv**, **Today**, **7 days**, **30 days**, or **All time**; toggle between **Quota %** and **API-equivalent USD**; track **Quota plan** and **Pay-As-You-Go (PAYG)** API usage separately; view per-model breakdowns and top conversations.
- **Quota efficiency & calibration**: Tracks weekly and 5h `Tokens / 1%` and estimated `100%` quota budget per cycle in SQLite, comparing live cycles against your historical baseline.
- **Multi-account & subagent attribution**: Filter SQLite stats by account (or `All`) and automatically include swarm, teamwork, and nested subagent usage in conversation totals.
- **Caveman & Handoff savings**: Estimates gross & net output savings from Caveman mode and avoided multi-turn carried input/cache tokens & quota/USD savings from `/handoff` resumed sessions across **Conv**, **Today**, **7d**, **30d**, and **All time**.
- **Customization & i18n (GUI)**: Settings popover with **EN / TR** language switcher, `A− / A+` font-size scaling, custom plan budget calibration, and plugin version badge.
- **Full drill-downs**: Agent & model usage, Caveman savings, Handoff savings, heaviest Tool calls, MCP tools (active & deferred), Rules & memory, Skills, Agents & subagents, Artifacts, and Context growth sparkline.
- **Automatic GitHub updates**: Checks `blx10/AGY-Context-Plugin` on load and installs newer versions automatically in place (disable with `AGY_CONTEXT_NO_AUTO_UPDATE=1` or `--no-auto-update`).
- **100% local telemetry**: Reads local Antigravity transcripts and SQLite databases on your machine — no conversation data is ever sent anywhere.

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
3. Run the live interactive terminal dashboard (or open in a right-side split pane) with **Node.js 22+** or **Bun**:
   ```bash
   node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs
   node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --pane
   # Or with Bun for faster startup:
   bun ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs
   ```
   Interactive keys: `v` Bar/Grid · `p` Conv/30d/All · `e` Expand sub-rows · `h` Guidance history · `1-9,0,f` / `a` Drill-downs · `c` Switch conversation · `r` Refresh · `u` Update · `q` Quit.
4. *(Optional)* Add the live 2-line context bar to the `agy` CLI status bar in `~/.gemini/antigravity-cli/settings.json` (uses stale-while-revalidate disk caching for ~50ms updates with Bun / ~140ms with Node):
   ```json
   {
     "statusLine": {
       "command": "node ~/.gemini/config/plugins/context-tui/bin/context-tui.mjs --statusline",
       "stack_with_default": true
     }
   }
   ```
   *(You can swap `node` for `bun` directly in `command` for even lower startup overhead.)*

### 3. Recommended Companion Skills: Quota-Saver Trio (`/grill-me` + `/caveman` + `/handoff`)

AGY Context Plugin automatically detects these three companion skills and pairs them with real-time advisories across every stage of a session:

1. **Before coding (`< 80K`) — [`/grill-me` (`mattpocock/skills`)](https://github.com/mattpocock/skills)**: Interviews you upfront across the design tree so ambiguous assumptions don't burn `100K+` tokens on dead-end rewrites.
   ```bash
   npx skills add mattpocock/skills --skill grill-me --skill grilling -g
   ```
2. **During coding — [`/caveman` (`JuliusBrussee/caveman`)](https://github.com/JuliusBrussee/caveman)**: Strips prose fluff while keeping 100% of technical substance, cutting expensive reply tokens and history growth by `~65%`.
   ```bash
   agy plugin install https://github.com/JuliusBrussee/caveman
   ```
3. **At phase boundaries (`80K–120K`, or `< 200K` mid-debug) — [`/handoff` (`blx10/agy-handoff`)](https://github.com/blx10/agy-handoff)**: Replaces waiting for `70%` (`~358K+` on `512K`) with a `<=500`-word, max-3-tool-call handoff and clipboard resume block so a fresh session resumes in 1 turn.
   ```bash
   curl --create-dirs -fsSL https://raw.githubusercontent.com/blx10/agy-handoff/main/skills/handoff/SKILL.md \
     -o ~/.gemini/config/skills/handoff/SKILL.md
   ```

## Credits

- Based on the original **[agy-context](https://github.com/ahmetdotsh/agy-context)** plugin created by **[@ahmetdotsh](https://github.com/ahmetdotsh)**.
- Companion quota workflow integrates **[/grill-me](https://github.com/mattpocock/skills)** by **[@mattpocock](https://github.com/mattpocock)**, **[/caveman](https://github.com/JuliusBrussee/caveman)** by **[@JuliusBrussee](https://github.com/JuliusBrussee)**, and **[/handoff](https://github.com/blx10/agy-handoff)** based on **[u/ChillHeadz](https://www.reddit.com/user/ChillHeadz/)**'s Phase Handoff design on **[r/google_antigravity](https://www.reddit.com/r/google_antigravity/comments/1yigw49/comment/19tz5e7rd74kl/)**.

## License

[MIT](gui/context/LICENSE)
