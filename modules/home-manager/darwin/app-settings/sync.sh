#!/usr/bin/env bash
# Compare each app's live settings with its nix-config snapshot.
# Runs before `just build` and changes nothing unless you choose it.
set -euo pipefail

snapshots="modules/home-manager/darwin/app-settings"
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"

normalize_plist() {
  /usr/bin/plutil -convert xml1 -o - "$1"
}

normalize_json() {
  jq -S . "$1"
}

# Vorssaint keeps its settings in an export you create from its UI. Tinycast
# writes its settings file directly, so the live file is the source for both.
sync_app() {
  local app="$1" snapshot="$2" live="$3" normalize="$4"

  [ -f "$live" ] || return 0
  [ -f "$snapshot" ] || return 0

  if cmp -s <("$normalize" "$snapshot") <("$normalize" "$live"); then
    return 0
  fi

  if [ ! -t 0 ]; then
    echo "$app settings differ from nix-config; skipping because no terminal is attached." >&2
    return 0
  fi

  echo "$app settings differ between nix-config and $live:"
  diff <("$normalize" "$snapshot") <("$normalize" "$live") | head -n 40 || true
  echo

  while true; do
    read -r -p "[p]ull local settings into nix-config / [o]verwrite local settings from nix-config / [s]kip (default): " choice
    case "${choice:-s}" in
    p | pull)
      cp "$live" "$snapshot"
      echo "Pulled $app settings into $snapshot. Review with: git diff -- $snapshot"
      break
      ;;
    o | overwrite)
      backup="$live.bak-$(date +%Y%m%d-%H%M%S)"
      cp "$live" "$backup"
      cp "$snapshot" "$live"
      echo "Replaced $live with the nix-config snapshot. Previous file saved at $backup."
      if [ "$app" = "Vorssaint" ]; then
        echo "The running app does not change until you use Import settings in Vorssaint."
      else
        echo "Restart $app if it is running, so it reads the restored file."
      fi
      break
      ;;
    s | skip)
      echo "Skipped $app. The build continues without changing its settings."
      break
      ;;
    *)
      echo "Enter p, o or s."
      ;;
    esac
  done
}

sync_app "Vorssaint" \
  "$snapshots/vorssaint.plist" \
  "$config_home/vorssaint/settings.plist" \
  normalize_plist

sync_app "Tinycast" \
  "$snapshots/tinycast.json" \
  "$config_home/tinycast/settings.json" \
  normalize_json
