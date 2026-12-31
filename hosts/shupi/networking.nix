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

  # The Broadcom PHY on end0 drops the link with EEE active. The eee=off DT parameter covers boots;
  # this unit also applies it without a reboot and verifies it, retrying until the PHY is attached.
  systemd.services.end0-eee-off = {
    description = "Disable Energy-Efficient Ethernet on end0";
    wantedBy = ["multi-user.target"];
    bindsTo = ["sys-subsystem-net-devices-end0.device"];
    after = ["sys-subsystem-net-devices-end0.device" "NetworkManager.service"];
    startLimitIntervalSec = 0;
    path = [pkgs.ethtool];
    enableStrictShellChecks = true;
    script = ''
      # May fail when eee=off leaves no mode to change; the status decides.
      ethtool --set-eee end0 eee off || echo "set-eee failed, checking status"
      status=$(ethtool --show-eee end0)
      echo "$status"
      # "not supported" is what ethtool reports once the DT parameter disables every mode.
      grep -Eq 'EEE status: (disabled|not supported)$' <<<"$status"
    '';
    serviceConfig = {
      # Not oneshot: boot must not wait for the retries.
      Type = "exec";
      RemainAfterExit = true;
      Restart = "on-failure";
      RestartSec = 5;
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
