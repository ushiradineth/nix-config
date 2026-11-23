{
  lib,
  devices,
  dnsServer,
}: let
  vpnDevices = lib.filterAttrs (_: device: device.mullvad or false) devices;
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
    // lib.optionalAttrs (vpnDevices != {}) {
      "dhcp.shuwrt_vpn" = {
        type = "tag";
        lists.dhcp_option = ["6,${dnsServer}"];
      };
    };
  macs = map (device: lib.toLower device.mac) (builtins.attrValues vpnDevices);
in {
  managedSections = lib.mapAttrs (_: section: section.type) sections;
  settings = lib.concatMapAttrs (sectionName: section:
    lib.mapAttrs' (key: value: lib.nameValuePair "${sectionName}.${key}" value)
    ((section.options or {}) // {shuwrt_managed = "1";}))
  sections;
  lists = lib.concatMapAttrs (sectionName: section:
    lib.mapAttrs' (key: value: lib.nameValuePair "${sectionName}.${key}" value) (section.lists or {}))
  sections;
  guard = ''
    chain shuwrt_vpn_guard {
      type filter hook forward priority -10; policy accept;
      ${lib.optionalString (macs != []) ''iifname "br-lan" ether saddr { ${lib.concatStringsSep ", " macs} } oifname != { "br-lan", "wgmullvad" } counter drop comment "Selected devices must use Mullvad"''}
    }
  '';
}
