{
  llm-agents,
  pkgs,
  ...
}: let
  shared = ../../shared;
  settings = pkgs.writeText "opencode.json" (builtins.toJSON (import ./config.nix));
  files = pkgs.runCommand "opencode-config" {} ''
    mkdir -p "$out"
    cp -R ${./config/plugins} "$out/plugins"
    ln -s ${./config/HARNESS.md} "$out/HARNESS.md"
    ln -s ${./config/cli.json} "$out/cli.json"
    ln -s ${settings} "$out/opencode.json"
    cp -R ${shared}/{AGENTS.md,CLAUDE.md,commands,instructions,prompts,skills,tools} "$out/"
  '';
in {
  imports = [./terminal];

  home.packages = [
    (import ./package.nix {
      inherit pkgs;
      upstream = llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.opencode2;
    })
    pkgs.nodejs
  ];

  home.file.".config/opencode" = {
    recursive = true;
    source = files;
  };
}
