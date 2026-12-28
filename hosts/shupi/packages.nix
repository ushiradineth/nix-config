{pkgs, ...}: {
  environment.systemPackages = [
    pkgs.herdr-core # Terminals for coding agents
  ];
}
