# AGY Context Plugin — Project Rules

## Versioning & GitHub Sync

- **Minor version bump on every GitHub sync**: Whenever syncing changes to GitHub (`origin/main`), bump the **minor** version (`X.Y.Z` → `X.(Y+1).0`, e.g. `1.4.2` → `1.5.0`) in both:
  - `gui/context/plugin.json`
  - `tui/context-tui/plugin.json`
- Both manifests must stay on the exact same version so the built-in GitHub auto-updater (`updater.mjs`) detects and installs updates consistently across GUI and TUI.

## GUI / TUI Parity & Local Install

- Keep shared engine modules (`cost_store.mjs`, `analyzer.mjs`, `pricing.mjs`, `pricing.json`) in sync between `gui/context/sidecars/context_panel/` and `tui/context-tui/bin/engine/`.
- After editing the repo, mirror updates to the locally installed plugins (`~/.gemini/config/plugins/context` and `~/.gemini/config/plugins/context-tui`) and verify both syntax and live behavior.
