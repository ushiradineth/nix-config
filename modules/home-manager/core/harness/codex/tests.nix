{
  pkgs,
  llm-agents,
}: let
  inherit (pkgs) lib;
  module = import ./default.nix {inherit pkgs llm-agents;};
  codex = builtins.head module.home.packages;
  install =
    lib.mapAttrsToList (target: file: ''
      mkdir -p "$(dirname "$HOME/${target}")"
      ln -s ${file.source} "$HOME/${target}"
    '')
    module.home.file;
in
  pkgs.runCommand "codex-workflow-tests" {nativeBuildInputs = [codex pkgs.jq];} ''
    export HOME="$TMPDIR/home" CODEX_HOME="$TMPDIR/home/.codex"
    mkdir -p "$CODEX_HOME" workspace
    printf '%s\n' 'model = "gpt-5.4"' 'model_reasoning_effort = "low"' > "$CODEX_HOME/config.toml"
    printf '%s\n' 'Existing user guidance' > "$CODEX_HOME/AGENTS.md"
    mkdir -p "$HOME/.agents/skills/local-fixture"
    printf '%s\n' '---' 'name: local-fixture' 'description: User-owned fixture skill.' '---' > "$HOME/.agents/skills/local-fixture/SKILL.md"
    ${lib.concatStringsSep "\n" install}
    cd workspace
    codex -p jiyu debug prompt-input 'fixture' > prompt.json
    jq -e '[.. | strings] | any(contains("# Codex runtime")) and any(contains("Existing user guidance")) and any(contains("jiyu-mode/SKILL.md")) and any(contains("local-fixture/SKILL.md"))' prompt.json
    grep -Fx 'model = "gpt-5.4"' "$CODEX_HOME/config.toml"
    grep -Fx 'model_reasoning_effort = "low"' "$CODEX_HOME/config.toml"
    touch "$out"
  ''
