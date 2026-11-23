{
  config,
  llm-agents,
  pkgs,
  ...
}: let
  upstream = llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
  shared = ../../shared;
  managed = ./config;
  package = import ./package.nix {
    inherit pkgs managed shared;
    upstream = upstream.pi;
    claude = upstream.claude-code;
    inherit (config.programs.jiyu-pi) defaultModel;
  };
in {
  options.programs.jiyu-pi.defaultModel = pkgs.lib.mkOption {
    type = pkgs.lib.types.strMatching "[^/[:space:]]+/[^[:space:]]+";
    default = "jiyu/auto";
    description = "Pi's default model as provider/model. Applied to the home settings on activation.";
  };

  config.home = {
    packages = [package upstream.claude-code];
    activation.piDefaultModel = config.lib.dag.entryAfter ["writeBoundary"] ''
      run ${pkgs.lib.getExe package.applyDefaultModel} ${pkgs.lib.escapeShellArg "${config.home.homeDirectory}/.pi/agent"}
    '';
    file = {
      ".pi/agent/extensions/managed".source = "${managed}/extensions/managed";
      ".pi/agent/skills".source = "${shared}/skills";
      ".pi/agent/AGENTS.md".text =
        builtins.readFile (shared + "/AGENTS.md")
        + "\n"
        + builtins.readFile (shared + "/instructions/shell.md");
      ".pi/agent/APPEND_SYSTEM.md".source = ./config/APPEND_SYSTEM.md;
    };
  };
}
