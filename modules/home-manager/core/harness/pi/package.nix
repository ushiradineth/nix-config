{
  pkgs,
  upstream,
  managed,
  shared,
}: let
  # Keep the JavaScript SDK available for extension loading and type checking.
  pi = upstream.override {useBun = false;};
in
  pkgs.writeShellApplication {
    name = "pi";
    runtimeInputs = [pkgs.coreutils];
    text = ''
      agent_dir="''${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
      mkdir -p "$agent_dir"
      if [ ! -e "$agent_dir/settings.json" ]; then
        install -m 600 ${managed}/settings.json "$agent_dir/settings.json"
      fi
      export PI_MANAGED_SHARED=${shared}
      export PI_MANAGED_BINARY=${pi}/bin/pi
      exec ${pi}/bin/pi "$@"
    '';
    passthru = {inherit pi managed shared;};
  }
