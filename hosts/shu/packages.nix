{pkgs, ...}: let
  wonder = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
    pname = "wonder";
    version = "0.2.285";

    src = pkgs.fetchurl {
      name = "Wonder-${finalAttrs.version}-arm64.dmg";
      url = "https://download.todesktop.com/260604iu721fo/Wonder%20${finalAttrs.version}%20-%20Build%20261129qg100hmkg-arm64.dmg";
      hash = "sha256-5gAPpatFcwiNIpxC8sSZIXVHE7IeKoWigyQCKYWQY/k=";
    };

    nativeBuildInputs = [pkgs.undmg];
    sourceRoot = ".";
    dontFixup = true; # Preserve the vendor's macOS code signature.

    installPhase = ''
      runHook preInstall
      mkdir -p "$out/Applications"
      cp -R Wonder.app "$out/Applications/"
      runHook postInstall
    '';

    meta.platforms = ["aarch64-darwin"];
  });
in {
  environment.systemPackages = with pkgs; [
    localsend # AirDrop Alternative
    openfortivpn # OpenVPN client compatible with Fortinet VPNs
    restic # Backup tool for macOS code backup
    websocat # WebSocket client
    wonder
    herdr-core # Terminals for coding agents
  ];

  programs.myx.enable = true;
}
