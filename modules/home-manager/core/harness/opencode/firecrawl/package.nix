{
  aws-lc,
  lib,
  buildNpmPackage,
  fetchCrate,
  importNpmLock,
  makeWrapper,
  nodejs,
  pkg-config,
  rustPlatform,
  zstd,
}: let
  mcp = buildNpmPackage {
    pname = "opencode-firecrawl-mcp";
    version = (lib.importJSON ./mcp/package.json).dependencies.firecrawl-mcp;
    src = ./mcp;
    npmDeps = importNpmLock {npmRoot = ./mcp;};
    inherit (importNpmLock) npmConfigHook;
    npmFlags = ["--ignore-scripts"];
    dontNpmBuild = true;
    installPhase = ''
      runHook preInstall
      mkdir -p "$out/lib"
      cp -r server.mts node_modules "$out/lib/"
      runHook postInstall
    '';
  };
in
  rustPlatform.buildRustPackage (finalAttrs: {
    pname = "firecrawl-local";
    version = "0.1.1";
    src = fetchCrate {
      inherit (finalAttrs) pname version;
      unpack = false;
      hash = "sha256-Wg+DfYs2h6q0XG1K1cLd3yGEnIg1AeJBRd9MMnh76WQ=";
    };
    cargoHash = "sha256-aX5ratj+E3t2lG0iHTzjjlGl/FgA+4vFuHWabLPYXdI=";
    patches = [./packaged-mcp.patch];
    env = {
      FIRECRAWL_MCP_NODE = lib.getExe nodejs;
      FIRECRAWL_MCP_ENTRY = "${mcp}/lib/server.mts";
    };
    nativeBuildInputs = [makeWrapper pkg-config];
    buildInputs = [aws-lc zstd];
    postFixup = ''
      wrapProgram "$out/bin/firecrawl-local" \
        --set FIRECRAWL_CLOUD off \
        --set FIRECRAWL_LOCAL_BROWSER never \
        --unset FIRECRAWL_API_KEY \
        --set FIRECRAWL_CLI_CREDENTIALS /dev/null
    '';
    meta = {
      description = "Firecrawl's local web scraper and crawler";
      homepage = "https://github.com/firecrawl/firecrawl/tree/main/apps/local";
      license = lib.licenses.agpl3Only;
      mainProgram = "firecrawl-local";
      platforms = ["aarch64-darwin"];
    };
  })
