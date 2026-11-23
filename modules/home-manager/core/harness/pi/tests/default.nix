{
  pkgs,
  llm-agents,
  nodeTypes,
}: let
  module = import ../default.nix {inherit pkgs llm-agents;};
  package = builtins.head module.home.packages;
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
        "@earendil-works/pi-coding-agent" = ["${sdk}/dist/index.d.ts"];
        "@earendil-works/pi-coding-agent/path-utils" = ["${sdk}/dist/core/tools/path-utils.d.ts"];
        typebox = ["${sdk}/node_modules/typebox/build/index.d.mts"];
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
  assert settings.defaultProvider == "jiyu";
  assert settings.defaultModel == "auto";
  assert settings.defaultThinkingLevel == opencode.providers.openai.settings.reasoningEffort;
  assert module.home.file.".pi/agent/skills".source == "${../../../shared}/skills";
    pkgs.runCommand "pi-workflow-tests" {
      src = source;
      nativeBuildInputs = [pkgs.nodejs pkgs.typescript];
      PI_TEST_BINARY = "${package.pi}/bin/pi";
      PI_TEST_EXTENSION_PATH = "${module.home.file.".pi/agent/extensions/managed".source}/index.ts";
    } ''
      export HOME="$TMPDIR/home"
      mkdir -p "$HOME"
      tsc --project ${tsconfig}
      node --test "$src/harness/pi/tests/workflow.test.mts"
      touch "$out"
    ''
