{config, ...}: let
  dir = "${config.home.homeDirectory}/nix-config/modules/home-manager/darwin/herdr";
  link = path: {
    source = config.lib.file.mkOutOfStoreSymlink "${dir}/${path}";
    force = true;
  };
in {
  # Herdr reloads its config on every save and writes to it, so it uses the checkout itself.
  # The whole folder is linked: Herdr misses edits inside mods that are linked one by one.
  xdg.configFile."herdr-app" = link "home";

  # The factory command: a manager agent per project, with workers in git worktrees.
  xdg.configFile."factory" = link "factory";
  home.file.".local/bin/factory" = link "factory/factory.mjs";
}
