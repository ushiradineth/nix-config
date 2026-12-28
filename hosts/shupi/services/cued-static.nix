{
  config,
  pkgs,
  ...
}: let
  port = config.ports.cuedStatic;
  # Same cued revision as cued.nix, so the legal pages match the deployed app source.
  source = pkgs.fetchzip {
    url = "https://codeload.github.com/ushiradineth/cued/tar.gz/3a1cb6c7ac946ec5db0931a3153307f0fdade3b0";
    extension = "tar.gz";
    hash = "sha256-lJDKpf6dUeW75+5BmYhE/uaPspE/GL/2V68UEnRUnSI=";
  };
  # TikTok domain verification files. Each file name carries the token, and the content repeats it.
  tiktokFile = token: pkgs.writeText "tiktok${token}.txt" "tiktok-developers-site-verification=${token}\n";
  site = pkgs.runCommand "cued-static-site" {} ''
    mkdir -p $out/m
    cp ${source}/docs/index.html ${source}/docs/privacy.html ${source}/docs/terms.html ${source}/docs/site.css $out/
    cp ${tiktokFile "xryM78hYti3em5NTpIJ3z2Qrzdvs6IeX"} $out/tiktokxryM78hYti3em5NTpIJ3z2Qrzdvs6IeX.txt
    cp ${tiktokFile "xKvJsgcW6MHNNzSGUDAolj6b7McpzT5e"} $out/tiktokxKvJsgcW6MHNNzSGUDAolj6b7McpzT5e.txt
    cp ${tiktokFile "dnMFb7FOzpSMcoOlCA63gTNHtoQjm6D7"} $out/m/tiktokdnMFb7FOzpSMcoOlCA63gTNHtoQjm6D7.txt
  '';
in {
  services.nginx = {
    enable = true;
    recommendedGzipSettings = false;
    virtualHosts."cued-static" = {
      listen = [
        {
          addr = "127.0.0.1";
          inherit port;
        }
      ];
      root = site;
      locations."/" = {
        tryFiles = "$uri $uri/ $uri.html =404";
        index = "index.html";
      };
    };
  };
}
