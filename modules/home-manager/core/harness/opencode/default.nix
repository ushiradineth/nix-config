{
  llm-agents,
  pkgs,
  ...
}: let
  shared = ../../shared;
  browse = pkgs.callPackage ./browse.nix {};
  withBrowse = pkgs.lib.meta.availableOn pkgs.stdenv.hostPlatform browse;
  browseSettings = pkgs.lib.optionalAttrs withBrowse {
    mcp.servers.browse = {
      type = "local";
      command = ["${browse}/bin/browse" "mcp"];
      cwd = "{env:HOME}";
      pool = true;
    };
  };
  settings = pkgs.writeText "opencode.json" (builtins.toJSON (pkgs.lib.recursiveUpdate (import ./config.nix) browseSettings));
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

  home.packages =
    [
      (import ./package.nix {
        inherit pkgs;
        upstream = llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.opencode2;
      })
      pkgs.nodejs
    ]
    ++ pkgs.lib.optional withBrowse browse;

  home.file.".config/opencode" = {
    recursive = true;
    source = files;
  };
}
