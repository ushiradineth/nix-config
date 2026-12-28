{
  hostname,
  pkgs,
  ...
}: {
  services.mullvad-vpn.enable = false;
  services.resolved.enable = false;

  networking.hostName = hostname;
  networking.networkmanager = {
    enable = true;
    dns = "none"; # Set nameservers manually
  };

  networking.nameservers = ["127.0.0.1"]; # Use local AdGuard

  # The Broadcom PHY on end0 drops the link repeatedly with EEE active.
  systemd.services.end0-eee-off = {
    description = "Disable Energy-Efficient Ethernet on end0";
    wantedBy = ["multi-user.target"];
    bindsTo = ["sys-subsystem-net-devices-end0.device"];
    after = ["sys-subsystem-net-devices-end0.device"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${pkgs.ethtool}/bin/ethtool --set-eee end0 eee off";
    };
  };

  # Shupi has no IPv6 route. Traefik and cloudflared try IPv6 first and fail.
  boot.kernel.sysctl = {
    "net.ipv6.conf.all.disable_ipv6" = 1;
    "net.ipv6.conf.default.disable_ipv6" = 1;
  };

  # Ensure containers use AdGuard on the host via docker0 interface
  virtualisation.docker.daemon.settings = {
    dns = ["172.17.0.1"];
  };
}
