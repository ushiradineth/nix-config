{
  lib,
  devices,
  dnsServer,
}: let
  vpnDevices = lib.filterAttrs (_: device: device.mullvad or false) devices;
  firstPbrPolicy =
    if vpnDevices ? shupi
    then "pbr.shuwrt_shupi_cloudflare"
    else null;
  cloudflare = {
    mac = lib.toLower vpnDevices.shupi.mac;
    interface = "wan";
    port = "7844";
    protocols = ["tcp" "udp"];
    # IPv4 addresses for region1.v2.argotunnel.com and region2.v2.argotunnel.com.
    addresses = [
      "198.41.192.7"
      "198.41.192.27"
      "198.41.192.37"
      "198.41.192.47"
      "198.41.192.57"
      "198.41.192.67"
      "198.41.192.77"
      "198.41.192.107"
      "198.41.192.167"
      "198.41.192.227"
      "198.41.200.13"
      "198.41.200.23"
      "198.41.200.33"
      "198.41.200.43"
      "198.41.200.53"
      "198.41.200.63"
      "198.41.200.73"
      "198.41.200.113"
      "198.41.200.193"
      "198.41.200.233"
    ];
  };
  hostSections = lib.mapAttrs' (name: device:
    lib.nameValuePair "dhcp.shuwrt_host_${name}" {
      type = "host";
      options = {
        inherit name;
        inherit (device) ip mac;
      };
      lists.tag = lib.optional (device.mullvad or false) "shuwrt_vpn";
    })
  devices;
  vpnSections =
    lib.concatMapAttrs (name: device: {
      "pbr.shuwrt_${name}" = {
        type = "policy";
        options = {
          name = "${name} via Mullvad Singapore";
          src_addr = device.mac;
          interface = "wgmullvad";
          enabled = "1";
        };
      };
      "firewall.shuwrt_vpn_${name}" = {
        type = "rule";
        options = {
          name = "Allow ${name} to Mullvad";
          src = "lan";
          dest = "mullvad";
          src_mac = device.mac;
          proto = "all";
          target = "ACCEPT";
        };
      };
      "firewall.shuwrt_dns_${name}" = {
        type = "rule";
        options = {
          name = "Prevent ${name} router DNS bypass";
          src = "lan";
          src_mac = device.mac;
          proto = "tcp udp";
          dest_port = "53";
          target = "REJECT";
        };
      };
    })
    vpnDevices;
  sections =
    hostSections
    // vpnSections
    // lib.optionalAttrs (firstPbrPolicy != null) {
      "${firstPbrPolicy}" = {
        type = "policy";
        options = {
          name = "Shupi Cloudflare Tunnel via WAN";
          src_addr = cloudflare.mac;
          dest_addr = lib.concatStringsSep " " cloudflare.addresses;
          dest_port = cloudflare.port;
          proto = lib.concatStringsSep " " cloudflare.protocols;
          inherit (cloudflare) interface;
          enabled = "1";
        };
      };
    }
    // lib.optionalAttrs (vpnDevices != {}) {
      "dhcp.shuwrt_vpn" = {
        type = "tag";
        lists.dhcp_option = ["6,${dnsServer}"];
      };
    };
  macs = map (device: lib.toLower device.mac) (builtins.attrValues vpnDevices);
in {
  inherit firstPbrPolicy;
  managedSections = lib.mapAttrs (_: section: section.type) sections;
  settings = lib.concatMapAttrs (sectionName: section:
    lib.mapAttrs' (key: value: lib.nameValuePair "${sectionName}.${key}" value)
    (section.options or {}))
  sections;
  lists = lib.concatMapAttrs (sectionName: section:
    lib.mapAttrs' (key: value: lib.nameValuePair "${sectionName}.${key}" value) (section.lists or {}))
  sections;
  guard = ''
    chain shuwrt_vpn_guard {
      type filter hook forward priority -10; policy accept;
      ${lib.optionalString (firstPbrPolicy != null) ''iifname "br-lan" ether saddr ${cloudflare.mac} oifname "${cloudflare.interface}" ip daddr { ${lib.concatStringsSep ", " cloudflare.addresses} } meta l4proto { ${lib.concatStringsSep ", " cloudflare.protocols} } th dport ${cloudflare.port} counter accept comment "Shupi Cloudflare Tunnel via WAN"''}
      ${lib.optionalString (macs != []) ''iifname "br-lan" ether saddr { ${lib.concatStringsSep ", " macs} } oifname != { "br-lan", "wgmullvad" } counter drop comment "Selected devices must use Mullvad"''}
    }
  '';
}
