{
  agents,
  hostname,
  managedInstallsEnabled,
  ...
}: {
  imports = [agents.homeModules.default];

  programs.jiyu = {
    firecrawl.enable = hostname == "shu";
    managedInstalls.enable = managedInstallsEnabled;
  };
}
