# OpenCode Hex Dictation

Local, private voice dictation for **OpenCode Desktop**, with a mic button inside the composer.

- Mic button sits **left of Send**
- Live text appears **while you speak**
- **Edits and deletions stay** — new speech keeps appending, Claude-style
- Blue outline only on the mic icon while recording
- **Send stops dictation**
- Uses **Hex + a local speech model** (GPU); Parakeet Unified English by default
- Works with **any Hex-supported GGUF speech model**; live partials require a streaming model
- No cloud speech API
- **The model is not bundled** — the installer downloads it, or you point it at your own

## Requirements

- Linux (tested on Ubuntu 26.04 with GNOME 50 Wayland)
- OpenCode Desktop **2.4.5** (the GUI plugin API is experimental)
- Hex **3.6.1+** (the installer can install it)
- Python 3 (used by `install.sh` to update OpenCode's config)
- A working microphone
- Internet on first setup (Hex + model download)

## Install

```bash
tar -xzf opencode-hex-dictation-*.tar.gz
cd opencode-hex-dictation
./install.sh
```

The default model is **`parakeet_unified_en`** — English, streaming, and the recommended model for live text.

Options:

```bash
./install.sh --model parakeet_unified_en        # any model id available in Hex
./install.sh --import-model /path/model.gguf   # bring your own GGUF
./install.sh --no-model                        # install the plugin only
./install.sh --check                           # verify the current setup
./install.sh --uninstall                       # remove the plugin entry + plugin files
```

After installing, **restart OpenCode Desktop** (or use **Settings → Extensions → Plugins → Reload**). The mic button will appear left of Send.

## Model

The model is not included in this repository/archive.

Recommended:

```bash
hex model install parakeet_unified_en
hex model use parakeet_unified_en
```

Model card / downloads: <https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf>

Why this model: it supports **streaming** inference, so partial text appears while you speak. `parakeet_v3` is a batch model and will not show live text.

Bring your own model:

```bash
hex model import /path/to/model.gguf
hex model use <the-id-it-prints>
```

The plugin does not hardcode a model. It uses whichever model Hex has selected, so any Hex-supported GGUF speech model can be used. Live partial text requires a **streaming** model; batch models still dictate, but text only appears when you stop.

## Manual install

If you prefer not to run the installer:

1. Copy the plugin:

   ```bash
   mkdir -p ~/.config/opencode/plugins
   cp -r plugin ~/.config/opencode/plugins/hex-dictation
   ```

2. Add it to `~/.config/opencode/opencode.json`:

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": [
       {
         "package": "/home/YOUR_USER/.config/opencode/plugins/hex-dictation",
         "options": {}
       }
     ]
   }
   ```

3. Install/select a streaming model:

   ```bash
   hex start
   hex model install parakeet_unified_en
   hex model use parakeet_unified_en
   ```

4. Restart OpenCode Desktop.

## Usage

- Click the mic icon, press **`Ctrl+Shift+M`**, or type **`/dictate`**.
- The mic icon gets a blue outline while recording.
- Speak — stable words are appended to the prompt as they arrive.
- Edit or delete any text while dictating; it will **not** be re-inserted. New speech appends at the end.
- Click the mic again to finish and apply the final transcript.
- Click **Send** (or press Enter) and dictation is cancelled automatically.

## How it works

The plugin uses Hex's local API:

1. `POST /dictations` with `partials: true` starts Hex's microphone capture.
2. The plugin consumes `/dictations/{id}/partials` (SSE).
3. Only **newly stable words** are appended to the composer. Text already in the prompt is never rewritten.
4. On stop, `/dictations/{id}/finish` returns the final transcript and only its missing tail is appended.
5. On send, `/dictations/{id}/cancel` stops the microphone.

No OS paste and no GNOME live-typing support is required. Hex is discovered through `~/.local/share/hex/local-api.json` (or `$XDG_DATA_HOME/hex/local-api.json`).

## Troubleshooting

**The mic button is missing**

- Open **Settings → Extensions → Plugins** and make sure `hex-dictation` is listed.
- Reload it there, or restart OpenCode Desktop.
- The plugin must be loaded with `features.gui: true`.

**No live text while speaking**

- The selected model must stream. Run:

  ```bash
  hex model use parakeet_unified_en
  ```

- `parakeet_v3` is batch-only and will not stream.

**"Hex is already dictating"**

Hex's own shortcut dictation is active. Finish or cancel it first.

**"Hex local API unavailable"**

```bash
hex start
```

Then check that `~/.local/share/hex/local-api.json` exists.

**The plugin loads but nothing happens**

- Restart OpenCode Desktop after updating the plugin.
- Check `hex status --json` — Hex must be running and listening.
- Re-run `./install.sh --check`.

**OpenCode updates**

The Desktop GUI plugin API is experimental. An OpenCode update may require a plugin update and a restart.

## Uninstall

```bash
./install.sh --uninstall
```

Or manually:

```bash
rm -rf ~/.config/opencode/plugins/hex-dictation
```

Then remove the plugin entry from `~/.config/opencode/opencode.json` and restart OpenCode.

The model and Hex stay installed. Remove them with Hex only if you want to:

```bash
hex model remove parakeet_unified_en
```

## Files

```text
opencode-hex-dictation/
├── README.md
├── LICENSE
├── .gitignore
├── install.sh
└── plugin/
    ├── package.json
    ├── index.ts
    └── gui-experimental.cjs
```

`plugin/` is the actual OpenCode plugin package. `install.sh` copies it to `~/.config/opencode/plugins/hex-dictation` and adds it to `opencode.json`.

## License

- This plugin: **MIT** — see `LICENSE`.
- Hex: MIT.
- The model is **not included**. The recommended NVIDIA Parakeet model is governed by its own license (currently the **NVIDIA Open Model License**; some mirrors/older revisions list CC-BY-4.0).

This project is not affiliated with Anomaly, OpenCode, Hex, or NVIDIA.
