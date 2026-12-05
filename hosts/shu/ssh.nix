{myvars, ...}: let
  addresses = myvars.hostAddresses;
  targets = builtins.attrNames addresses ++ builtins.attrValues addresses;
in {
  # Sort before Apple's 100-macos.conf because the first KexAlgorithms wins.
  environment.etc."ssh/ssh_config.d/050-fleet-kex.conf".text = ''
    Host ${builtins.concatStringsSep " " targets}
      KexAlgorithms ^mlkem768x25519-sha256
  '';

  # The shared SSH module applies these authentication restrictions only on Linux.
  services.openssh.extraConfig = ''
    PasswordAuthentication no
    KbdInteractiveAuthentication no
  '';
}
