{
  config,
  mylib,
  myvars,
  ...
}: let
  profileBin = "/etc/profiles/per-user/${myvars.username}/bin";
in {
  home = {
    homeDirectory = "/Users/${myvars.username}";

    # Don't show the "Last login" message for every new terminal.
    file.".hushlogin" = {
      text = "";
    };

    # Apps started outside a shell, such as Vorssaint, look for these CLIs in ~/.local/bin.
    # force replaces links that were made by hand.
    file.".local/bin/claude" = {
      source = config.lib.file.mkOutOfStoreSymlink "${profileBin}/claude";
      force = true;
    };
    file.".local/bin/codex" = {
      source = config.lib.file.mkOutOfStoreSymlink "${profileBin}/codex";
      force = true;
    };
  };

  imports =
    mylib.scanPaths ./.
    ++ [
      ../core
    ];

  programs.herdr-config = {
    enable = true;
    checkout = "/Users/${myvars.username}/herdr-config";
  };
}
