{
  agents,
  config,
  hostname,
  lib,
  managedInstallsEnabled,
  ...
}: {
  imports = [agents.homeModules.default];

  programs.jiyu = {
    firecrawl.enable = hostname == "shu";
    managedInstalls.enable = managedInstallsEnabled;
    claude.statusLineCommand = "${lib.escapeShellArg "${config.home.profileDirectory}/bin/ai-quota"} claude-statusline";
  };
}
