{
  myvars,
  lib,
  pkgs,
  ...
}: {
  programs.ssh = {
    enable = true;
    enableDefaultConfig = false;
    extraOptionOverrides = lib.mkMerge [
      {
        IgnoreUnknown = "UseKeychain,AddKeysToAgent";
        ForwardAgent = "yes";
        AddKeysToAgent = "yes";
        IdentityFile = "~/.ssh/${myvars.username}";
      }
      (lib.mkIf pkgs.stdenv.hostPlatform.isDarwin {
        UseKeychain = "yes";
      })
    ];
  };
}
