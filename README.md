# AGY Context Plugin

See how much of your Antigravity context window, prompt cache, and plan quota each conversation uses — right inside a native side panel, with zero extra AI calls.

<img src="context/assets/preview.jpg" alt="Context panel preview" width="360">

## What it shows

- **Live context usage**: Switch between a clean usage bar and a 10x10 grid to see how messages, tools, skills, and rules fill your window.
- **USD & Quota view**: Toggle between estimated USD cost and your plan's quota share (`Free`, `AI Pro`, `AI Ultra 5x/20x`, or `Custom`).
- **Cache hit & savings**: Track how well prompt caching is working and how much cost or quota it saves.
- **Usage breakdown**: Check usage for **This conv**, **30 days**, or **All time**, broken down by model.
- **Caveman savings**: Automatically shows estimated savings if you use Caveman mode.
- **Helpful tips & history**: Get quick tips when context gets heavy, with a built-in history for each conversation.
- **100% local**: Reads your local session files on your machine — nothing is sent anywhere.

## Install

1. Download or clone this repository.
2. Copy the `context` folder to your Antigravity plugins directory:
   - **macOS / Linux:** `~/.gemini/config/plugins/context`
   - **Windows:** `%USERPROFILE%\.gemini\config\plugins\context`
3. Restart Antigravity.
4. Type `/context` in any conversation (or use the sidecar `+` button) to open the panel.

## Credits

Based on the original **[agy-context](https://github.com/ahmetdotsh/agy-context)** plugin created by **[@ahmetdotsh](https://github.com/ahmetdotsh)**.

## License

[MIT](context/LICENSE)
