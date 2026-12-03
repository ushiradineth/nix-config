{
  myvars,
  lib,
}: let
  devices = import ./devices.nix {inherit myvars;};
  generated = import ./device-config.nix {
    inherit lib devices;
    dnsServer = myvars.hostLocalAddresses.shupi;
  };
  values = builtins.attrValues devices;
in
  assert lib.assertMsg (lib.length (lib.unique (map (device: device.ip) values)) == lib.length values) "Router devices must have unique addresses";
  assert lib.assertMsg (lib.length (lib.unique (map (device: lib.toLower device.mac) values)) == lib.length values) "Router devices must have unique MACs";
  assert lib.assertMsg (lib.all (name: builtins.match "[a-z][a-z0-9_]*" name != null) (builtins.attrNames devices)) "Use simple lowercase device names";
  assert lib.assertMsg (lib.all (device: builtins.match "([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}" device.mac != null && builtins.match "192\\.168\\.1\\.[0-9]{1,2}" device.ip != null && lib.toInt (lib.last (lib.splitString "." device.ip)) > 1 && builtins.isBool (device.mullvad or false)) values) "Devices need a MAC, an address in 192.168.1.2-99, and a boolean mullvad flag"; {
    inherit devices;
    inherit (generated) firstPbrPolicy managedSections;
    legacySections = {
      "dhcp.shupi" = "host";
      "pbr.shupi" = "policy";
      "firewall.shupi_mullvad" = "rule";
      "firewall.shupi_router_dns" = "rule";
    };
    # OpenWrt data, not a NixOS module. Credentials stay on the router.
    board = "linksys,mx2000";
    revision = "r38881-facdbc3037";
    # Public host key verified during bring-up; distinguishes overlapping home LANs.
    sshHostKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGi16zRPFREmmOS2j6z/3QjIWWN2uKa26oAfkplikFS/";
    firmware = {
      version = "ipq50xx-2026.11.20";
      source = "https://github.com/kuncy7/openwrt-nss-edma";
      sourceRevision = "facdbc303784";
      file = "openwrt-qualcommax-ipq50xx-linksys_mx2000-squashfs-sysupgrade.bin";
      sha256 = "5118206572fcb7014b1e6779aeb03bbbe68ab0e2c7dbe9181fa57c9252234eb3";
    };

    # Check section identities before using anonymous indexes.
    sections = {
      "system.@system[0]" = "system";
      "firewall.@defaults[0]" = "defaults";
      "firewall.@zone[1]" = "zone";
      "dhcp.lan" = "dhcp";
      "dropbear.main" = "dropbear";
      "network.globals" = "globals";
      "network.wgmullvad" = "interface";
      "network.mullvad_peer" = "wireguard_wgmullvad";
      "firewall.mullvad" = "zone";
      "pbr.config" = "pbr";
      "rpcd.shuwrt_monitor" = "login";
      "nss.general" = "nss";
      "wireless.radio0" = "wifi-device";
      "wireless.radio1" = "wifi-device";
      "wireless.default_radio0" = "wifi-iface";
      "wireless.default_radio1" = "wifi-iface";
    };
    guards = {
      "firewall.@zone[1].name" = "wan";
      "network.lan.ipaddr" = "192.168.1.1/24";
      "network.wan.proto" = "dhcp";
      "wireless.radio0.band" = "2g";
      "wireless.radio1.band" = "5g";
    };
    settings =
      generated.settings
      // {
        "system.@system[0].hostname" = "shuwrt";
        "system.@system[0].timezone" = "GST-4";
        "system.@system[0].zonename" = "Asia/Dubai";

        # NSS supplies its own fast path, RPS and IRQ placement.
        "network.globals.packet_steering" = "0";
        "nss.general.enabled" = "1";
        "nss.general.enable_rps" = "1";
        "nss.general.wifi_offload" = "1";
        "nss.general.topology" = "dsa";

        # Provision the private key separately; this overlay preserves it.
        "network.wgmullvad.proto" = "wireguard";
        "network.wgmullvad.auto" = "1";
        "network.wgmullvad.mtu" = "1420";
        "network.mullvad_peer.public_key" = "sFHv/qzG7b6ds5pow+oAR3G5Wqp9eFbBD3BmEGBuUWU=";
        "network.mullvad_peer.endpoint_host" = "138.199.60.2";
        "network.mullvad_peer.endpoint_port" = "51820";
        "network.mullvad_peer.route_allowed_ips" = "0";
        "network.mullvad_peer.persistent_keepalive" = "25";
        "firewall.mullvad.name" = "mullvad";
        "firewall.mullvad.network" = "wgmullvad";
        "firewall.mullvad.input" = "REJECT";
        "firewall.mullvad.output" = "ACCEPT";
        "firewall.mullvad.forward" = "REJECT";
        "firewall.mullvad.masq" = "1";
        "firewall.mullvad.mtu_fix" = "1";
        "pbr.config.enabled" = "1";
        "pbr.config.resolver_set" = "none";
        "pbr.config.strict_enforcement" = "1";
        "pbr.config.ipv6_enabled" = "0";
        "pbr.config.nft_rule_counter" = "1";
        "rpcd.shuwrt_monitor.username" = "shuwrt-monitor";

        "dhcp.lan.start" = "100";
        "dhcp.lan.limit" = "100";
        "dhcp.lan.leasetime" = "24h";

        "dropbear.main.enable" = "1";
        "dropbear.main.Interface" = "lan";
        "dropbear.main.Port" = "22";
        "dropbear.main.PasswordAuth" = "off";
        "dropbear.main.RootPasswordAuth" = "off";

        "firewall.@defaults[0].input" = "REJECT";
        "firewall.@defaults[0].output" = "ACCEPT";
        "firewall.@defaults[0].forward" = "REJECT";
        "firewall.@defaults[0].syn_flood" = "1";
        # Kernel flowtables bypass ECM classification and prevent NSS acceleration.
        "firewall.@defaults[0].flow_offloading" = "0";
        "firewall.@defaults[0].flow_offloading_hw" = "0";
        "firewall.@zone[1].input" = "REJECT";
        "firewall.@zone[1].forward" = "DROP";

        # UAE now. Change both countries to LK and rescan after moving.
        "wireless.radio0.country" = "AE";
        "wireless.radio0.channel" = "11";
        "wireless.radio0.htmode" = "HE20";
        "wireless.radio1.country" = "AE";
        "wireless.radio1.channel" = "36";
        "wireless.radio1.htmode" = "HE160";
        "wireless.default_radio0.ssid" = "shusys";
        "wireless.default_radio0.encryption" = "psk2+ccmp";
        "wireless.default_radio0.disabled" = "0";
        "wireless.default_radio0.wmm" = "1";
        "wireless.default_radio1.ssid" = "shusys";
        "wireless.default_radio1.encryption" = "psk2+ccmp";
        "wireless.default_radio1.disabled" = "0";
        "wireless.default_radio1.wmm" = "1";
      };
    lists =
      generated.lists
      // {
        "network.wgmullvad.addresses" = ["10.75.77.39/32" "fc00:bbbb:bbbb:bb01::c:4d26/128"];
        "network.mullvad_peer.allowed_ips" = ["0.0.0.0/0" "::/0"];
        "rpcd.shuwrt_monitor.read" = ["shuwrt-monitor"];
        "rpcd.shuwrt_monitor.write" = [];
      };
    removedFiles = ["/etc/nftables.d/30-shupi-vpn.nft"];
    files = {
      "/etc/nftables.d/30-shuwrt-vpn.nft" = generated.guard;
      "/usr/share/rpcd/acl.d/shuwrt-monitor.json" = builtins.toJSON {
        shuwrt-monitor = {
          description = "Read-only router health and Homepage";
          read = {
            ubus = {
              system = ["info"];
              "network.device" = ["status"];
              "network.interface.wgmullvad" = ["status"];
              file = ["read"];
              uci = ["get"];
            };
            file = {
              "/proc/stat" = ["read"];
              "/proc/sys/kernel/random/boot_id" = ["read"];
              "/sys/class/thermal/thermal_zone0/temp" = ["read"];
              "/sys/devices/virtual/thermal/thermal_zone0/temp" = ["read"];
            };
            uci = ["pbr"];
          };
        };
      };
    };
  }
