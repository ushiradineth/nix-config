{
  lib,
  pkgs,
  pkgs-unstable,
  myvars,
  ...
}: {
  # Define a user account. Don't forget to set a password with ‘passwd’.
  system.primaryUser = myvars.username;

  # Enable zsh for initial login
  programs.zsh.enable = true;

  users.users."${myvars.username}" = {
    description = myvars.userFullname;
    home = "/Users/${myvars.username}";
    shell = pkgs.zsh;
  };

  environment.systemPackages = [
    pkgs-unstable.terminal-notifier # macOS notifications
  ];

  # GUI apps launched from Finder or Spotlight do not inherit the shell PATH.
  # Include the Nix user profile so tools such as Claude Code are discoverable.
  launchd.user.envVariables.PATH = lib.concatStringsSep ":" [
    "/etc/profiles/per-user/${myvars.username}/bin"
    "/run/current-system/sw/bin"
    "/nix/var/nix/profiles/default/bin"
    "/opt/homebrew/bin"
    "/usr/bin"
    "/bin"
    "/usr/sbin"
    "/sbin"
  ];
}
