{
  mylib,
  myvars,
  ...
}: {
  home = {
    homeDirectory = "/Users/${myvars.username}";

    # Don't show the "Last login" message for every new terminal.
    file.".hushlogin" = {
      text = "";
    };
  };

  imports =
    (builtins.filter (path: builtins.baseNameOf path != "herdr") (mylib.scanPaths ./.))
    ++ [
      ../core
    ];

  programs.herdr-config = {
    enable = true;
    checkout = "/Users/${myvars.username}/herdr-config";
  };
}
