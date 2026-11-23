_: {
  perSystem = {
    lib,
    pkgs,
    ...
  }: let
    myvars = import ../vars {};
    router = import ../hosts/shuwrt/config.nix {inherit myvars lib;};
    pairs = attrs: fn: lib.concatStringsSep "\n" (lib.mapAttrsToList fn attrs);
    args = key: value: "${lib.escapeShellArg key} ${lib.escapeShellArg value}";
    remote = pkgs.writeText "shuwrt-remote.sh" (
      lib.replaceStrings
      ["@BOARD@" "@REVISION@" "@GUARDS@" "@SETTINGS@" "@LISTS@" "@FILES@" "@MANAGED_NAMES@" "@SECTIONS@" "@LEGACY@" "@REMOVED_FILES@"]
      [
        (lib.escapeShellArg router.board)
        (lib.escapeShellArg router.revision)
        (pairs (router.sections // router.guards) (key: value: "require ${args key value}"))
        (pairs router.settings (key: value: "manage ${args key value}"))
        (pairs router.lists (key: values: "manage_list ${args key (lib.concatStringsSep " " values)}"))
        (pairs router.files (path: content: "manage_file ${args path content}"))
        (lib.escapeShellArg (lib.concatStringsSep " " (builtins.attrNames router.managedSections)))
        (pairs router.managedSections (key: value: "manage_section ${args key value}"))
        (pairs router.legacySections (key: value: "remove_section ${args key value}"))
        (lib.concatMapStringsSep "\n" (path: "remove_file ${lib.escapeShellArg path}") router.removedFiles)
      ]
      (builtins.readFile ../hosts/shuwrt/remote.sh)
    );
    bundle = pkgs.runCommand "shuwrt-config" {} ''
      mkdir -p "$out"
      cp ${remote} "$out/remote.sh"
      cp ${pkgs.writeText "shuwrt.json" (builtins.toJSON router)} "$out/config.json"
    '';
  in {
    checks.shuwrt-monitor = import ../hosts/shupi/services/shuwrt-monitor/tests {inherit pkgs;};
    packages.shuwrt-config = bundle;
    packages.shuwrt = pkgs.writeShellApplication {
      name = "shuwrt";
      runtimeInputs = [pkgs.openssh pkgs.coreutils pkgs.gzip];
      text = ''
        remote_script=${remote}
        router_known_hosts=${pkgs.writeText "shuwrt-known-hosts" "mx2000-openwrt ${router.sshHostKey}\n"}
        ${builtins.readFile ../hosts/shuwrt/deploy.sh}
      '';
    };
    checks.shuwrt-config = assert lib.assertMsg (lib.all (key: !(builtins.elem (lib.last (lib.splitString "." key)) ["key" "private_key" "password"])) (builtins.attrNames (router.settings // router.lists))) "Router credentials must not enter the Nix store";
    assert router.settings."dropbear.main.Interface" == "lan";
    assert router.settings."dropbear.main.PasswordAuth" == "off";
    assert router.settings."firewall.@zone[1].input" == "REJECT";
    assert router.settings."nss.general.enabled" == "1";
    assert router.settings."nss.general.wifi_offload" == "1";
    assert router.settings."firewall.@defaults[0].flow_offloading" == "0";
    assert router.settings."firewall.@defaults[0].flow_offloading_hw" == "0";
    assert router.settings."network.globals.packet_steering" == "0";
    assert router.settings."network.mullvad_peer.route_allowed_ips" == "0";
    assert router.settings."pbr.config.strict_enforcement" == "1";
    assert router.settings."network.mullvad_peer.endpoint_host" == "138.199.60.2";
    assert router.settings."network.mullvad_peer.public_key" == "sFHv/qzG7b6ds5pow+oAR3G5Wqp9eFbBD3BmEGBuUWU=";
    assert lib.length (lib.unique (map (device: device.ip) (builtins.attrValues router.devices))) == lib.length (builtins.attrNames router.devices);
    assert lib.length (lib.unique (map (device: lib.toLower device.mac) (builtins.attrValues router.devices))) == lib.length (builtins.attrNames router.devices);
    assert lib.all (name: builtins.match "[a-z][a-z0-9_]*" name != null) (builtins.attrNames router.devices);
    assert lib.all (device: builtins.match "([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}" device.mac != null && lib.hasPrefix "192.168.1." device.ip && (lib.toInt (lib.last (lib.splitString "." device.ip))) > 1 && (lib.toInt (lib.last (lib.splitString "." device.ip))) < 100) (builtins.attrValues router.devices);
      pkgs.runCommand "shuwrt-config-check" {nativeBuildInputs = [pkgs.shellcheck];} ''
        shellcheck -s sh ${remote}
        touch "$out"
      '';
  };
}
