{
  config,
  hostname,
  mysecrets,
  myvars,
  lib,
  pkgs,
  ...
}: {
  age.secrets.cloudflare-tunnel-token.file = "${mysecrets}/${hostname}/cloudflare-tunnel-token.age";

  services.cloudflared = {
    enable = true;
    # This release needs Go 1.27.4, newer than Shupi's pinned nixpkgs provides.
    package = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
      pname = "cloudflared";
      version = "2026.11.2";
      src = pkgs.fetchurl {
        url = "https://github.com/cloudflare/cloudflared/releases/download/${finalAttrs.version}/cloudflared-linux-arm64";
        hash = "sha256-BKe38IvOhdVrJv/h/b+7IaB0SVo2PRbweDxA4ltcUoE=";
      };

      dontUnpack = true;
      dontStrip = true;
      installPhase = ''
        runHook preInstall
        install -Dm755 "$src" "$out/bin/cloudflared"
        runHook postInstall
      '';

      meta = {
        mainProgram = "cloudflared";
        platforms = ["aarch64-linux"];
      };
    });
    tunnels = {
      "shupi" = {
        credentialsFile = config.age.secrets.cloudflare-tunnel-token.path;
        default = "http_status:404";
      };
    };
  };

  systemd.services."cloudflared-tunnel-shupi" = {
    after = lib.optional config.services.mullvad-vpn.enable "mullvad-daemon.service";
    wants = lib.optional config.services.mullvad-vpn.enable "mullvad-daemon.service";
    partOf = lib.optional config.services.mullvad-vpn.enable "mullvad-daemon.service";

    environment = {
      # Avoid tunnel startup failures when local DNS (127.0.0.1) is temporarily unavailable.
      TUNNEL_DNS_RESOLVER_ADDRS = "1.1.1.1:53,1.0.0.1:53";
      # Split tunneling otherwise retains the VPN source address on the LAN interface.
      TUNNEL_EDGE_BIND_ADDRESS = lib.mkIf config.services.mullvad-vpn.enable myvars.hostLocalAddresses.shupi;
    };

    unitConfig = {
      StartLimitIntervalSec = 0;
    };

    serviceConfig = {
      # Exclude each new PID without running cloudflared itself as root.
      ExecStartPost = lib.mkIf config.services.mullvad-vpn.enable "+${config.services.mullvad-vpn.package}/bin/mullvad split-tunnel add $MAINPID";
      Restart = lib.mkForce "always";
      RestartSec = "30s";
    };
  };
}
