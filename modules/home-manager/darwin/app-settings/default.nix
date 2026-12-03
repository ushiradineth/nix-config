{
  config,
  lib,
  pkgs,
  ...
}: let
  seedOrWarn = app: relativePath: source: normalize: let
    target = "${config.xdg.configHome}/${relativePath}";
    snapshot = "modules/home-manager/darwin/app-settings/${baseNameOf source}";
    q = lib.escapeShellArg;
  in ''
    (
      if [[ ! -e ${q target} && ! -L ${q target} ]]; then
        run /bin/mkdir -p -m 700 ${q (builtins.dirOf target)}
        run /bin/sh -c 'umask 077; set -C; /bin/cat "$1" > "$2"' seed ${q "${source}"} ${q target}
      elif [[ -f ${q target} ]] \
        && current=$(${normalize} ${q target} 2>/dev/null) \
        && saved=$(${normalize} ${q "${source}"} 2>/dev/null); then
        if [[ "$current" != "$saved" ]]; then
          printf 'Warning: %s settings differ from nix-config. To keep the local changes, review and copy %s to %s.\n' ${q app} ${q target} ${q snapshot} >&2
        fi
      else
        printf 'Warning: could not compare %s settings at %s with nix-config. Existing settings were left untouched.\n' ${q app} ${q target} >&2
      fi
    )
  '';
in {
  # Seed writable files instead of replacing app edits with Nix store symlinks.
  home.activation.seedAppSettings = config.lib.dag.entryAfter ["writeBoundary"] (
    seedOrWarn "Tinycast" "tinycast/settings.json" ./tinycast.json
    "${lib.getExe pkgs.jq} -cSe -s 'select(length == 1) | .[0] | objects'"
    + seedOrWarn "Vorssaint" "vorssaint/settings.plist" ./vorssaint.plist
    "/usr/bin/plutil -convert xml1 -o -"
  );
}
