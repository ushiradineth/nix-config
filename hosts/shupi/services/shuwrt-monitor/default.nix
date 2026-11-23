{
  config,
  lib,
  pkgs,
  myvars,
  ...
}: let
  devices = import ../../../shuwrt/devices.nix {inherit myvars;};
  settings = pkgs.writeText "shuwrt-monitor.json" (builtins.toJSON {
    routerUrl = "http://192.168.1.1/ubus";
    username = "shuwrt-monitor";
    passwordFile = "/var/lib/shuwrt-monitor/rpc-password";
    stateFile = "/var/lib/shuwrt-monitor/state.json";
    ntfyUrl = "http://127.0.0.1:${toString config.ports.ntfy}/alerts";
    metricsUrl = "http://127.0.0.1:${toString config.ports.victoriametrics}/api/v1/import/prometheus";
    vpnExpected = lib.any (device: device.mullvad or false) (builtins.attrValues devices);
    verifyCollectorExit = devices.shupi.mullvad or false;
    expectedVpnCountry = "Singapore";
    wanDevice = "wan";
    thresholds = {
      cpuPercent = 85;
      memoryAvailablePercent = 15;
      flashAvailableMiB = 8;
      temperatureC = 85;
    };
  });
in {
  systemd.services.shuwrt-monitor-credentials = {
    description = "Prepare private read-only router credentials";
    before = ["homepage-dashboard.service" "shuwrt-monitor.service"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      StateDirectory = "shuwrt-monitor";
      StateDirectoryMode = "0700";
      UMask = "0077";
    };
    script = ''
      set -eu
      if [ ! -s /var/lib/shuwrt-monitor/rpc-password ]; then
        ${pkgs.openssl}/bin/openssl rand -hex 32 > /var/lib/shuwrt-monitor/rpc-password
      fi
      printf 'HOMEPAGE_VAR_SHUWRT_PASSWORD=%s\n' "$(cat /var/lib/shuwrt-monitor/rpc-password)" \
        > /var/lib/shuwrt-monitor/homepage.env
      chmod 600 /var/lib/shuwrt-monitor/rpc-password /var/lib/shuwrt-monitor/homepage.env
    '';
  };

  systemd.services.shuwrt-monitor = {
    description = "Check router resources, publish metrics, and notify ntfy";
    after = ["network-online.target" "shuwrt-monitor-credentials.service" "docker-ntfy.service" "docker-victoriametrics.service"];
    wants = ["network-online.target" "docker-ntfy.service" "docker-victoriametrics.service"];
    requires = ["shuwrt-monitor-credentials.service"];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.python3}/bin/python3 ${./monitor.py} --config ${settings}";
      StateDirectory = "shuwrt-monitor";
      StateDirectoryMode = "0700";
      UMask = "0077";
      TimeoutStartSec = "50s";
      NoNewPrivileges = true;
      PrivateTmp = true;
      PrivateDevices = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      ProtectKernelTunables = true;
      ProtectControlGroups = true;
      RestrictAddressFamilies = ["AF_INET" "AF_INET6"];
      CapabilityBoundingSet = "";
    };
  };

  systemd.timers.shuwrt-monitor = {
    description = "Check shuwrt every minute";
    wantedBy = ["timers.target"];
    timerConfig = {
      OnBootSec = "2m";
      OnUnitActiveSec = "1m";
      AccuracySec = "5s";
    };
  };

  systemd.services.homepage-dashboard = {
    after = ["shuwrt-monitor-credentials.service"];
    requires = ["shuwrt-monitor-credentials.service"];
  };
  services.homepage-dashboard.environmentFiles = ["/var/lib/shuwrt-monitor/homepage.env"];
}
