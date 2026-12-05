#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
PLUGIN_DIR="$CONFIG_ROOT/plugins/hex-dictation"
CONFIG="$CONFIG_ROOT/opencode.json"
DATA_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/hex"
API_FILE="$DATA_ROOT/local-api.json"
DEFAULT_MODEL="parakeet_unified_en"
MODEL="${HEX_MODEL:-$DEFAULT_MODEL}"
IMPORT_MODEL=""
NO_MODEL=0
ACTION="install"

usage() {
  cat <<'EOF'
OpenCode Hex Dictation installer

Usage:
  ./install.sh                         Install/update the plugin and default model
  ./install.sh --model <id>            Use a specific Hex model id
  ./install.sh --import-model <file>   Import a GGUF model and use it
  ./install.sh --no-model              Install only the plugin
  ./install.sh --check                 Verify the current setup
  ./install.sh --uninstall             Remove the plugin entry and files
  ./install.sh --help                  Show this help

Environment:
  HEX_MODEL                            Default model id (parakeet_unified_en)
  XDG_CONFIG_HOME, XDG_DATA_HOME       Standard XDG overrides

Notes:
  - The model is not bundled. The installer uses Hex's catalog or a GGUF you provide.
  - Live text requires a streaming model (parakeet_unified_en is recommended).
  - Restart OpenCode Desktop after installing or updating.
EOF
}

die() { echo "error: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

hex_cmd() {
  if have hex; then command -v hex
  elif [ -x "$HOME/.local/bin/hex" ]; then printf '%s\n' "$HOME/.local/bin/hex"
  else return 1
  fi
}

ensure_hex() {
  HEX="$(hex_cmd || true)"
  if [ -z "${HEX:-}" ]; then
    have curl || die "curl is required to install Hex"
    echo "Hex is not installed; installing it..."
    chmod g-w,o-w "$HOME/.local/bin" 2>/dev/null || true
    curl -fsSL https://anoma.ly/hex/install-linux.sh | sh
    HEX="$(hex_cmd || true)"
    [ -n "${HEX:-}" ] || die "Hex installation failed; install it from https://anoma.ly/hex"
  fi
}

ensure_config() {
  mkdir -p "$CONFIG_ROOT"
  if [ ! -f "$CONFIG" ]; then
    local jsonc="${CONFIG%.json}.jsonc"
    if [ -f "$jsonc" ]; then
      die "found $jsonc; this installer edits $CONFIG. Add the plugin entry manually or use a .json config."
    fi
    cat > "$CONFIG" <<'JSON'
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": []
}
JSON
  fi
}

update_config() {
  local mode="$1"
  python3 - "$CONFIG" "$PLUGIN_DIR" "$mode" <<'PY'
import json, os, shutil, sys, time

cfg, plugin, mode = sys.argv[1], sys.argv[2], sys.argv[3]
original = None
if os.path.exists(cfg):
    with open(cfg, "r", encoding="utf-8") as handle:
        original = handle.read()
    try:
        data = json.loads(original)
    except Exception as error:
        sys.exit(f"could not parse {cfg}: {error}")
else:
    data = {"$schema": "https://opencode.ai/config.json"}

plugins = data.get("plugins")
if plugins is None:
    plugins = []
elif not isinstance(plugins, list):
    sys.exit(f"{cfg}: 'plugins' is not a list; refusing to overwrite it")

target = os.path.abspath(plugin)

def same(entry):
    if isinstance(entry, str):
        return os.path.abspath(entry) == target
    if isinstance(entry, dict):
        value = entry.get("package")
        return isinstance(value, str) and os.path.abspath(value) == target
    return False

before = plugins[:]
plugins = [entry for entry in plugins if not same(entry)]
if mode == "add":
    plugins.append({"package": plugin, "options": {}})

if before == plugins and original is not None:
    print("Plugin config already up to date.")
    raise SystemExit(0)

data["plugins"] = plugins
serialized = json.dumps(data, indent=2, ensure_ascii=False) + "\n"

if original is not None:
    backup = cfg + ".bak-" + time.strftime("%Y%m%d-%H%M%S") + "-" + str(os.getpid())
    shutil.copy2(cfg, backup)

tmp = cfg + ".tmp-" + str(os.getpid())
try:
    with open(tmp, "w", encoding="utf-8") as handle:
        handle.write(serialized)
    os.replace(tmp, cfg)
finally:
    if os.path.exists(tmp):
        os.remove(tmp)

print(("Added" if mode == "add" else "Removed") + " " + plugin + " in " + cfg)
PY
}

check_config_entry() {
  python3 - "$CONFIG" "$PLUGIN_DIR" <<'PY'
import json, os, sys

cfg, plugin = sys.argv[1], sys.argv[2]
with open(cfg, "r", encoding="utf-8") as handle:
    data = json.load(handle)
plugins = data.get("plugins")
if not isinstance(plugins, list):
    print("plugin entry: MISSING ('plugins' is not a list)")
    sys.exit(1)
target = os.path.abspath(plugin)

def same(entry):
    if isinstance(entry, str):
        return os.path.abspath(entry) == target
    if isinstance(entry, dict):
        value = entry.get("package")
        return isinstance(value, str) and os.path.abspath(value) == target
    return False

if not any(same(entry) for entry in plugins):
    print("plugin entry: MISSING")
    sys.exit(1)
print("plugin entry: ok")
PY
}

install_plugin() {
  mkdir -p "$CONFIG_ROOT/plugins"
  if [ -e "$PLUGIN_DIR" ]; then
    local backup="${PLUGIN_DIR}.bak-$(date +%Y%m%d-%H%M%S)-$$"
    mv "$PLUGIN_DIR" "$backup"
    echo "Backed up previous plugin to $backup"
  fi
  mkdir -p "$PLUGIN_DIR"
  cp "$SCRIPT_DIR/plugin/package.json" "$PLUGIN_DIR/"
  cp "$SCRIPT_DIR/plugin/index.ts" "$PLUGIN_DIR/"
  cp "$SCRIPT_DIR/plugin/gui-experimental.cjs" "$PLUGIN_DIR/"
  echo "Installed plugin to $PLUGIN_DIR"
}

install_model() {
  if [ "$NO_MODEL" = 1 ]; then
    echo "Skipping model setup."
    return
  fi

  "$HEX" start >/dev/null 2>&1 || true

  if [ -n "$IMPORT_MODEL" ]; then
    [ -f "$IMPORT_MODEL" ] || die "model file not found: $IMPORT_MODEL"
    echo "Importing $IMPORT_MODEL ..."
    if ! output="$("$HEX" model import "$IMPORT_MODEL")"; then
      echo "Warning: model import failed. The plugin is installed; import it later with 'hex model import'." >&2
      return
    fi
    printf '%s\n' "$output"
    clean="$(printf '%s\n' "$output" | sed -E 's/\x1B\[[0-9;]*[mK]//g' | awk 'NF{last=$0} END{print last}')"
    id="$(printf '%s' "$clean" | tr -d '[:space:]')"
    if [ -z "$id" ]; then
      echo "Warning: could not read the imported model id. Run 'hex model list' and select it in Hex." >&2
      return
    fi
    if ! "$HEX" model status "$id" >/dev/null 2>&1; then
      echo "Warning: imported model '$id' could not be verified. Run 'hex model list' and select it." >&2
      return
    fi
    if ! "$HEX" model use "$id"; then
      echo "Warning: could not select model '$id'. Select it in Hex settings." >&2
      return
    fi
    MODEL="$id"
  else
    echo "Installing model $MODEL ..."
    if ! "$HEX" model install "$MODEL"; then
      if ! "$HEX" model status "$MODEL" >/dev/null 2>&1; then
        echo "Warning: could not install model '$MODEL'. The plugin is installed; run 'hex model install $MODEL' later." >&2
        return
      fi
    fi
    if ! "$HEX" model use "$MODEL"; then
      echo "Warning: could not select model '$MODEL'. Select it in Hex settings." >&2
      return
    fi
  fi

  "$HEX" model status "$MODEL" || true
}

check_setup() {
  [ -f "$CONFIG" ] || die "missing config: $CONFIG"
  check_config_entry

  [ -f "$PLUGIN_DIR/package.json" ] || die "missing plugin package in $PLUGIN_DIR"
  [ -f "$PLUGIN_DIR/index.ts" ] || die "missing plugin server entry in $PLUGIN_DIR"
  [ -f "$PLUGIN_DIR/gui-experimental.cjs" ] || die "missing GUI bundle in $PLUGIN_DIR"
  echo "plugin files: ok"

  [ -f "$API_FILE" ] || die "Hex local API file missing at $API_FILE; run: hex start"
  echo "Hex local API file: ok"

  HEX="$(hex_cmd || true)"
  [ -n "${HEX:-}" ] || die "hex not found; install it from https://anoma.ly/hex"
  if ! "$HEX" status --json | python3 -c 'import json,sys; data=json.load(sys.stdin); sys.exit(0 if data.get("listener",{}).get("running") else 1)'; then
    die "Hex listener is not running; run: hex start"
  fi
  echo "Hex listener: ok"

  "$HEX" model status "$MODEL" || true
  echo "Check complete."
}

# ---- argument parsing ------------------------------------------------------

while [ $# -gt 0 ]; do
  case "$1" in
    --model)
      [ $# -ge 2 ] || die "--model needs a model id"
      MODEL="$2"
      shift 2
      ;;
    --import-model)
      [ $# -ge 2 ] || die "--import-model needs a file path"
      IMPORT_MODEL="$2"
      shift 2
      ;;
    --no-model)
      NO_MODEL=1
      shift
      ;;
    --check)
      ACTION="check"
      shift
      ;;
    --uninstall)
      ACTION="uninstall"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1 (use --help)"
      ;;
  esac
done

have python3 || die "python3 is required"

case "$ACTION" in
  check)
    check_setup
    exit 0
    ;;
  uninstall)
    if [ -f "$CONFIG" ]; then
      update_config remove || echo "Warning: could not update $CONFIG; remove the plugin entry manually." >&2
    else
      echo "No config at $CONFIG; skipping plugin entry removal."
    fi
    rm -rf "$PLUGIN_DIR"
    echo "Removed $PLUGIN_DIR"
    echo "Restart OpenCode Desktop."
    echo "Hex and the model were left installed."
    exit 0
    ;;
esac

ensure_hex
ensure_config
install_plugin
update_config add
install_model

echo
echo "Done."
echo "Restart OpenCode Desktop (or Settings -> Extensions -> Plugins -> Reload)."
echo "The mic button appears left of Send."
