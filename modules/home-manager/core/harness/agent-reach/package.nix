{
  lib,
  fetchurl,
  python3Packages,
  ffmpeg-headless,
  deno,
}: let
  # Reach invokes yt-dlp as a Python module and requires this exact release.
  yt-dlp = python3Packages.buildPythonPackage {
    pname = "yt-dlp";
    version = "2026.8.19";
    format = "wheel";

    src = fetchurl {
      url = "https://files.pythonhosted.org/packages/69/b2/8cd1613f56eed7ceb64fbd4df3f1c01246bfb098e6f398228bafda22b80b/yt_dlp-2026.8.19-py3-none-any.whl";
      hash = "sha256-HVeJfpTGZloKb5vFSzTlhChOMsA0/6s6ffJdj3sk7t8=";
    };

    dependencies = with python3Packages; [
      brotli
      certifi
      mutagen
      pycryptodomex
      requests
      urllib3
      websockets
      yt-dlp-ejs
    ];
  };
in
  python3Packages.buildPythonApplication (finalAttrs: {
    pname = "agent-reach";
    version = "1.6.1";
    format = "wheel";

    src = fetchurl {
      url = "https://github.com/Panniantong/Agent-Reach/releases/download/v${finalAttrs.version}/agent_reach-${finalAttrs.version}-py3-none-any.whl";
      hash = "sha256-ahCFyuUxGMXxJxqyQEHlXsF8UJkyYSuRkgjwTRAYOss=";
    };

    dependencies = with python3Packages; [
      loguru
      pyyaml
      requests
      yt-dlp
    ];

    makeWrapperArgs = [
      "--prefix"
      "PATH"
      ":"
      (lib.makeBinPath [deno ffmpeg-headless])
      # Reach launches a fresh Python process for yt-dlp; the entry point's sys.path is not inherited.
      "--prefix"
      "PYTHONPATH"
      ":"
      (python3Packages.makePythonPath [yt-dlp])
    ];

    meta = {
      description = "Read-only platform search and retrieval CLI for agents";
      homepage = "https://github.com/Panniantong/Agent-Reach";
      license = lib.licenses.mit;
      mainProgram = "agent-reach";
    };
  })
