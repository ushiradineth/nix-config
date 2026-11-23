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
    config.lib.dag.entryAfter = _: script: script;
  };
  codex = builtins.head module.home.packages;
  install =
    lib.mapAttrsToList (target: file: ''
      mkdir -p "$(dirname "$HOME/${target}")"
      ln -s ${file.source} "$HOME/${target}"
    '')
    module.home.file;
  legacyProfile = pkgs.runCommand "home-manager-files" {} ''
    mkdir -p "$out/.codex"
    echo '# Previously managed profile' > "$out/.codex/jiyu.config.toml"
  '';
in
  pkgs.runCommand "codex-workflow-tests" {nativeBuildInputs = [codex pkgs.jq pkgs.remarshal];} ''
    export HOME="$TMPDIR/home" CODEX_HOME="$TMPDIR/home/.codex"
    mkdir -p "$CODEX_HOME" workspace
    printf '%s\n' 'model = "gpt-5.4"' 'model_reasoning_effort = "low"' > "$CODEX_HOME/config.toml"
    printf '%s\n' 'Existing user guidance' > "$CODEX_HOME/AGENTS.md"
    mkdir -p "$HOME/.agents/skills/local-fixture"
    printf '%s\n' '---' 'name: local-fixture' 'description: User-owned fixture skill.' '---' > "$HOME/.agents/skills/local-fixture/SKILL.md"
    ${lib.concatStringsSep "\n" install}
    apply_profile() {
      run() { "$@"; }
      ${module.home.activation.codexJiyuProfile}
    }
    profile="$CODEX_HOME/jiyu.config.toml"
    ln -s ${legacyProfile}/.codex/jiyu.config.toml "$profile"
    apply_profile
    test ! -L "$profile"
    test -w "$profile"
    remarshal -if toml -of json <"$profile" | jq -e '.features.code_mode and .suppress_unstable_features_warning and (.hooks | has("state") | not)'

    cat > "$profile" <<'EOF'
    # Local settings and native Codex hook review state
    model_reasoning_effort = "medium"
    [features]
    code_mode = false
    [hooks.state."fixture:stop:0:0"]
    trusted_hash = "sha256:fixture"
    enabled = false
    EOF
    apply_profile
    remarshal -if toml -of json <"$profile" | jq -e '
      .features.code_mode and .model_reasoning_effort == "medium"
      and .hooks.state["fixture:stop:0:0"] == {trusted_hash:"sha256:fixture", enabled:false}
    '
    grep -Fx '# Local settings and native Codex hook review state' "$profile"
    cp "$profile" expected-profile.toml
    apply_profile
    cmp "$profile" expected-profile.toml

    mv "$profile" user-profile.toml
    ln -s "$PWD/user-profile.toml" "$profile"
    if apply_profile; then echo 'Unexpectedly replaced a user symlink' >&2; exit 1; fi
    test -L "$profile"
    cmp user-profile.toml expected-profile.toml
    rm "$profile"
    mv user-profile.toml "$profile"
    cd workspace
    codex -C "$PWD" debug prompt-input 'fixture' > prompt.json
    codex --no-daemon -C "$PWD" debug prompt-input 'fixture' > embedded.json
    jq -e '[.. | strings] | any(contains("# Codex runtime"))' embedded.json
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
