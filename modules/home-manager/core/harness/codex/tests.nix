{
  pkgs,
  llm-agents,
}: let
  inherit (pkgs) lib;
  wakatimeStub = pkgs.writeShellScriptBin "wakatime-cli" ''
    printf '%s\n' "$@" >> "$WAKATIME_CALLS"
    echo 'unexpected stdout from WakaTime'
    exit 1
  '';
  module = import ./default.nix {
    inherit llm-agents;
    pkgs = pkgs // {wakatime-cli = wakatimeStub;};
  };
  codex = builtins.head module.home.packages;
  install =
    lib.mapAttrsToList (target: file: ''
      mkdir -p "$(dirname "$HOME/${target}")"
      ln -s ${file.source} "$HOME/${target}"
    '')
    module.home.file;
in
  pkgs.runCommand "codex-workflow-tests" {nativeBuildInputs = [codex pkgs.jq pkgs.remarshal];} ''
    export HOME="$TMPDIR/home" CODEX_HOME="$TMPDIR/home/.codex"
    mkdir -p "$CODEX_HOME" workspace
    printf '%s\n' 'model = "gpt-5.4"' 'model_reasoning_effort = "low"' > "$CODEX_HOME/config.toml"
    printf '%s\n' 'Existing user guidance' > "$CODEX_HOME/AGENTS.md"
    mkdir -p "$HOME/.agents/skills/local-fixture"
    printf '%s\n' '---' 'name: local-fixture' 'description: User-owned fixture skill.' '---' > "$HOME/.agents/skills/local-fixture/SKILL.md"
    ${lib.concatStringsSep "\n" install}
    cd workspace
    codex -C "$PWD" debug prompt-input 'fixture' > prompt.json
    jq -e '[.. | strings] | any(contains("# Codex runtime")) and any(contains("Existing user guidance")) and any(contains("jiyu-mode/SKILL.md")) and any(contains("local-fixture/SKILL.md"))' prompt.json
    printf '%s\n' 'developer_instructions = "Explicit fixture profile"' > "$CODEX_HOME/custom.config.toml"
    codex --profile=custom debug prompt-input 'fixture' > custom.json
    jq -e '[.. | strings] | any(contains("Explicit fixture profile")) and (any(contains("# Codex runtime")) | not)' custom.json
    codex -p default debug prompt-input 'fixture' > base.json
    jq -e '[.. | strings] | any(contains("Existing user guidance")) and (any(contains("# Codex runtime")) | not)' base.json
    codex -c 'model="gpt-5.4"' features list > features.txt
    grep -E '^code_mode +under development +false$' features.txt
    grep -Fx 'model = "gpt-5.4"' "$CODEX_HOME/config.toml"
    grep -Fx 'model_reasoning_effort = "low"' "$CODEX_HOME/config.toml"
    bash ${./test-hooks.sh}
    touch "$out"
  ''
