# Context for Antigravity (GUI)

Inspect your live Antigravity context window, prompt cache efficiency, real-time account quota, burn-rate ETA, API-equivalent cost, and quota token efficiency from a native sidecar panel — 100% locally with zero extra LLM calls.

<img src="assets/preview.jpg" alt="Context panel preview" width="380">

## Install

1. Clone or download [blx10/AGY-Context-Plugin](https://github.com/blx10/AGY-Context-Plugin).
2. Copy `gui/context` to your Antigravity plugins directory:
   - **macOS / Linux:** `~/.gemini/config/plugins/context`
   - **Windows:** `%USERPROFILE%\.gemini\config\plugins\context`
3. Restart Antigravity and open the panel via `/context` or the sidecar `+` button.

## Features

- **Live account quota & burn-rate ETA**: Real-time `5h` and `Weekly` remaining quota bars per model group (Gemini & Claude/GPT), compact reset countdowns, and live burn-rate ETA.
- **Antigravity-accurate context limit**: Reads Antigravity's per-conversation compaction cap (`256k`, `512k`, `1M`) from local session metadata, with Bar and `10×10` Grid visualizations.
- **Tabbed workbench**: Switch cleanly between **Breakdown**, **Cost**, **Tools**, and **Inspections**.
- **Cost, Quota % & PAYG tracking**: Filter by **Conv**, **Today**, **7d**, **30d**, or **All time**; separate **Quota** vs **PAYG** usage; switch accounts; inspect top conversations and full swarm/subagent totals.
- **Quota Efficiency card**: Measures weekly and 5h `Tokens / 1%` and estimated `100%` quota budget per cycle in local SQLite against your historical baseline.
- **Settings & i18n**: Built-in **EN / TR** switcher, `A− / A+` font scaling, custom plan calibration, Caveman savings tracker, and automatic GitHub updates.
- **100% local**: Reads local session and workspace telemetry directly inside Antigravity.

## Usage

Open the panel using the sidecar `+` button (`Context`), type `/context`, or ask Antigravity:

> Open the Context panel for this conversation

## Credits

Based on the original **[agy-context](https://github.com/ahmetdotsh/agy-context)** plugin by **[@ahmetdotsh](https://github.com/ahmetdotsh)**.

## License

[MIT](LICENSE)
