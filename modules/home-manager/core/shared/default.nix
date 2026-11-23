{
  config,
  managedInstallsEnabled ? false,
  pkgs,
  ...
}: let
  pnpm = import ../../../../lib/pnpm.nix {inherit config pkgs;};
in {
  imports = [./assistant];
  home.activation = pkgs.lib.optionalAttrs managedInstallsEnabled {
    fallowGlobalInstall = pnpm.mkGlobalInstall {
      packages = ["fallow@3.32.0"];
      stateFile = ".hm-fallow-packages";
      updatePackages = false;
    };
  };
}
