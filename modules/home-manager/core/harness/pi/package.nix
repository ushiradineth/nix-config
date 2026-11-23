{
  pkgs,
  upstream,
  claude,
  managed,
  shared,
  defaultModel,
}: let
  # Keep the JavaScript SDK available for extension loading and type checking.
  pi = upstream.override {useBun = false;};
  modelParts = builtins.match "([^/]+)/(.+)" defaultModel;
  model = {
    defaultProvider = builtins.elemAt modelParts 0;
    defaultModel = builtins.elemAt modelParts 1;
  };
  settings = builtins.fromJSON (builtins.readFile (managed + "/settings.json"));
  seed = pkgs.writeText "pi-settings.json" (builtins.toJSON (settings // model));
  applyDefaultModel = pkgs.writeShellApplication {
    name = "pi-apply-default-model";
    runtimeInputs = [pkgs.coreutils pkgs.jq];
    text = ''
      mkdir -p "$1"
      file="$1/settings.json"
      if [[ -L "$file" ]]; then
        file="$(realpath -e "$file")"
      elif [[ ! -e "$file" ]]; then
        install -m 600 ${seed} "$file"
        exit 0
      fi

      model=${pkgs.lib.escapeShellArg (builtins.toJSON model)}
      tmp="$(mktemp "$file.XXXXXX")"
      trap 'rm -f "$tmp"' EXIT
      jq -s --argjson model "$model" '
        if length != 1 or (.[0] | type != "object") then error("Expected a Pi settings object")
        else .[0] | select(. != (. + $model)) | . + $model end
      ' \
        "$file" > "$tmp"
      if [[ -s "$tmp" ]]; then
        mv "$tmp" "$file"
      fi
    '';
  };
in
  pkgs.writeShellApplication {
    name = "pi";
    runtimeInputs = [pkgs.coreutils pkgs.git pkgs.wakatime-cli];
    text = ''
      agent_dir="''${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
      mkdir -p "$agent_dir"
      if [ ! -e "$agent_dir/settings.json" ]; then
        install -m 600 ${seed} "$agent_dir/settings.json"
      fi
      export PI_MANAGED_SHARED=${shared}
      export PI_MANAGED_BINARY=${pi}/bin/pi
      export PI_MANAGED_CLAUDE=${pkgs.lib.getExe claude}
      if [[ -t 0 && -t 1 && -n "''${TMUX_PANE:-}" && -n "''${TMUX:-}" ]] &&
        ${pkgs.lib.getExe pkgs.tmux} set-option -p -t "$TMUX_PANE" @jiyu_pi_running 1 2>/dev/null; then
        trap '${pkgs.lib.getExe pkgs.tmux} set-option -pu -t "$TMUX_PANE" @jiyu_pi_running 2>/dev/null || :' EXIT
        ${pi}/bin/pi "$@"
      else
        exec ${pi}/bin/pi "$@"
      fi
    '';
    passthru = {inherit pi applyDefaultModel;};
  }
