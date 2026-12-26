{
  pkgs,
  llm-agents,
  nodeTypes,
}: let
  module = import ../default.nix {
    inherit pkgs llm-agents;
    config.programs.jiyu-pi.defaultModel = "fixture/model/version";
    config.programs.claude-code.finalPackage = llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.claude-code;
  };
  package = builtins.head module.config.home.packages;
  tmuxModule = import ../../../tmux {
    inherit pkgs;
    myvars.timezone = "UTC";
    config.xdg.cacheHome = "/unused-test-cache";
    config.home.homeDirectory = "/unused-test-home";
    config.home.sessionVariables = {
      LANG = "en_US.UTF-8";
      LC_ALL = "en_US.UTF-8";
    };
  };
  source = ../../..;
  sdk = "${package.pi}/lib/node_modules/@earendil-works/pi-coding-agent";
  tsconfig = pkgs.writeText "pi-workflow-tsconfig.json" (builtins.toJSON {
    compilerOptions = {
      target = "ES2023";
      lib = ["ES2023"];
      module = "ESNext";
      moduleResolution = "Bundler";
      strict = true;
      noEmit = true;
      allowImportingTsExtensions = true;
      verbatimModuleSyntax = true;
      erasableSyntaxOnly = true;
      skipLibCheck = true;
      types = ["node"];
      typeRoots = [nodeTypes];
      paths = {
        "@earendil-works/pi-ai" = ["${sdk}/node_modules/@earendil-works/pi-ai/dist/index.d.ts"];
        "@earendil-works/pi-coding-agent" = ["${sdk}/dist/index.d.ts"];
        "@earendil-works/pi-coding-agent/path-utils" = ["${sdk}/dist/core/tools/path-utils.d.ts"];
        typebox = ["${sdk}/node_modules/typebox/build/index.d.mts"];
        "typebox/value" = ["${sdk}/node_modules/typebox/build/value/index.d.mts"];
      };
    };
    files = [
      "${source}/harness/pi/config/extensions/managed/index.ts"
      "${source}/harness/pi/tests/workflow.test.mts"
    ];
  });
  settings = builtins.fromJSON (builtins.readFile ../config/settings.json);
  opencode = import ../../opencode/config.nix;
in
  assert module.options.programs.jiyu-pi.defaultModel.default == "jiyu/auto";
  assert settings.defaultThinkingLevel == opencode.providers.openai.settings.reasoningEffort;
  assert module.config.home.file.".pi/agent/skills".source == "${../../../shared}/skills";
    pkgs.runCommand "pi-workflow-tests" {
      src = source;
      nativeBuildInputs = [pkgs.nodejs pkgs.typescript pkgs.jq pkgs.tmux pkgs.git];
      PI_TEST_BINARY = "${package.pi}/bin/pi";
      PI_TEST_WRAPPER = pkgs.lib.getExe package;
      PI_TEST_TMUX_CONFIG = pkgs.writeText "pi-test-tmux.conf" tmuxModule.programs.tmux.extraConfig;
      PI_TEST_EXTENSION_PATH = "${module.config.home.file.".pi/agent/extensions/managed".source}/index.ts";
    } ''
      export HOME="$TMPDIR/home"
      mkdir -p "$HOME"

      apply=${pkgs.lib.getExe package.applyDefaultModel}
      agent="$HOME/.pi/agent"
      "$apply" "$agent"
      jq -e '.defaultProvider == "fixture" and .defaultModel == "model/version" and .enableSkillCommands' "$agent/settings.json"

      printf '%s\n' '{"defaultProvider":"openai","defaultModel":"old","defaultThinkingLevel":"high","custom":{"keep":true}}' > "$agent/settings.json"
      "$apply" "$agent"
      jq -e '. == {defaultProvider:"fixture",defaultModel:"model/version",defaultThinkingLevel:"high",custom:{keep:true}}' "$agent/settings.json"

      printf 'invalid JSON\n' > "$agent/settings.json"
      if "$apply" "$agent"; then
        echo 'Invalid settings unexpectedly accepted' >&2
        exit 1
      fi
      grep -Fx 'invalid JSON' "$agent/settings.json"

      tsc --project ${tsconfig}
      node --test "$src/harness/pi/tests/workflow.test.mts"
      touch "$out"
    ''
