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
      ["@BOARD@" "@REVISION@" "@GUARDS@" "@SETTINGS@" "@LISTS@" "@FILES@" "@MANAGED_NAMES@" "@SECTIONS@" "@LEGACY@" "@REMOVED_FILES@" "@FIRST_PBR_POLICY@"]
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
        (lib.optionalString (router.firstPbrPolicy != null) "prioritize_pbr_policy ${lib.escapeShellArg router.firstPbrPolicy}")
      ]
      (builtins.readFile ../hosts/shuwrt/remote.sh)
    );
    bundle = pkgs.runCommand "shuwrt-config" {} ''
      mkdir -p "$out"
      cp ${remote} "$out/remote.sh"
      cp ${pkgs.writeText "shuwrt.json" (builtins.toJSON router)} "$out/config.json"
    '';
  in {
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
  };
}
