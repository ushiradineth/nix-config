{
  llm-agents,
  pkgs,
  ...
}: let
  upstream = llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
  shared = ../../shared;
  managed = ./config;
in {
  home.packages = [
    (import ./package.nix {
      inherit pkgs managed shared;
      upstream = upstream.pi;
    })
  ];

  home.file = {
    ".pi/agent/extensions/managed".source = "${managed}/extensions/managed";
    ".pi/agent/skills".source = "${shared}/skills";
    ".pi/agent/AGENTS.md".text =
      builtins.readFile (shared + "/AGENTS.md")
      + "\n"
      + builtins.readFile (shared + "/instructions/shell.md");
    ".pi/agent/APPEND_SYSTEM.md".source = ./config/APPEND_SYSTEM.md;
  };
}
