_: final: prev: let
  version = "1.106.3";
  releases = {
    aarch64-linux = {
      arch = "arm64";
      hash = "sha256-0C6RBp/LjLYDHPwA1AbbJAkFrcL4nVk3vWpdQC708ss=";
    };
    x86_64-linux = {
      arch = "amd64";
      hash = "sha256-rFRIpFSYjSRjrKRna6kKkw1MgQFpwf1pHCDARmkkNeI=";
    };
  };
  system = prev.stdenv.hostPlatform.system;
in
  prev.lib.optionalAttrs (builtins.hasAttr system releases) {
    # Bridge the gap until pinned nixpkgs ships this patched ML-KEM release or newer.
    tailscale-pq =
      if prev.lib.versionAtLeast prev.tailscale.version version
      then prev.tailscale
      else let
        inherit (releases.${system}) arch hash;
      in
        final.stdenvNoCC.mkDerivation {
          pname = "tailscale";
          inherit version;
          src = final.fetchurl {
            url = "https://pkgs.tailscale.com/stable/tailscale_${version}_${arch}.tgz";
            inherit hash;
          };
          nativeBuildInputs = [final.makeWrapper final.installShellFiles];

          installPhase = ''
            runHook preInstall
            install -Dm755 -t "$out/bin" tailscale tailscaled
            install -Dm444 systemd/tailscaled.service "$out/lib/systemd/system/tailscaled.service"
            sed -i -e "s#/usr/sbin/tailscaled#$out/bin/tailscaled#g" -e '/^EnvironmentFile=/d' \
              "$out/lib/systemd/system/tailscaled.service"
            wrapProgram "$out/bin/tailscaled" \
              --prefix PATH : ${prev.lib.makeBinPath (with final; [getent iproute2 iptables shadow])} \
              --suffix PATH : ${prev.lib.makeBinPath [final.procps]}
            runHook postInstall
          '';
          postInstall = prev.lib.optionalString (final.stdenv.buildPlatform.canExecute final.stdenv.hostPlatform) ''
            installShellCompletion --cmd tailscale \
              --bash <("$out/bin/tailscale" completion bash) \
              --fish <("$out/bin/tailscale" completion fish) \
              --zsh <("$out/bin/tailscale" completion zsh)
          '';

          meta = {
            inherit (prev.tailscale.meta) description homepage license mainProgram;
            platforms = builtins.attrNames releases;
          };
        };
  }
