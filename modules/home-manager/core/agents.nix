{
  agents,
  hostname,
  lib,
  managedInstallsEnabled,
  ...
}: {
  imports = [agents.homeModules.default];

  programs.jiyu = {
    firecrawl.enable = hostname == "shu";
    managedInstalls.enable = managedInstallsEnabled;
    life = lib.mkIf (hostname == "shu") {
      enable = true;
      # Installed by the gwscli cask in hosts/shu/homebrew.nix.
      gwscliPath = "/opt/homebrew/bin/gwscli";
    };
  };
}
