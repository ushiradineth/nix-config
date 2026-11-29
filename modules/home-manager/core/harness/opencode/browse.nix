{
  lib,
  stdenvNoCC,
  fetchurl,
  makeWrapper,
}: let
  version = "0.1.5";
  sha256 = "d63b30d9b89d05070a3310d2d80435e06ab9cc35216b801acc68f969e14202bf";
in
  stdenvNoCC.mkDerivation {
    pname = "opencode-browse";
    inherit version;
    src = fetchurl {
      url = "https://anoma.ly/release/browse/files/${sha256}/opencode-browse-darwin-arm64-${version}.tgz";
      inherit sha256;
    };
    nativeBuildInputs = [makeWrapper];
    dontBuild = true;

    installPhase = ''
      runHook preInstall
      install -Dm755 bin/browse "$out/bin/browse"
      wrapProgram "$out/bin/browse" --set OPENCODE_BROWSER_AUTO_UPDATE off
      runHook postInstall
    '';

    meta = {
      description = "OpenCode Browse CLI and local browser MCP server";
      homepage = "https://github.com/anomalyco/browse";
      license = lib.licenses.mit;
      mainProgram = "browse";
      platforms = ["aarch64-darwin"];
    };
  }
