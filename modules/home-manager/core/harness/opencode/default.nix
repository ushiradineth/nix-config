{
  hostname,
  llm-agents,
  pkgs,
  ...
}: let
  shared = ../../shared;
  browse = pkgs.callPackage ./browse.nix {};
  firecrawl = pkgs.callPackage ./firecrawl/package.nix {};
  withBrowse = pkgs.lib.meta.availableOn pkgs.stdenv.hostPlatform browse;
  withFirecrawl = hostname == "shu" && pkgs.lib.meta.availableOn pkgs.stdenv.hostPlatform firecrawl;
  servers =
    pkgs.lib.optionalAttrs withBrowse {
      browse = {
        type = "local";
        command = ["${browse}/bin/browse" "mcp"];
        cwd = "{env:HOME}";
        pool = true;
      };
    }
    // pkgs.lib.optionalAttrs withFirecrawl {
      firecrawl = {
        type = "local";
        command = ["${firecrawl}/bin/firecrawl-local" "mcp" "--public-only"];
        cwd = "{env:HOME}";
        disabled = true;
        pool = true;
        codemode = false;
        timeout.execution = 60000;
      };
    };
  settings = pkgs.writeText "opencode.json" (builtins.toJSON (pkgs.lib.recursiveUpdate (import ./config.nix) {mcp = {inherit servers;};}));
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
    ++ pkgs.lib.optional withBrowse browse
    ++ pkgs.lib.optional withFirecrawl firecrawl;

  home.file.".config/opencode" = {
    recursive = true;
    source = files;
  };
}
