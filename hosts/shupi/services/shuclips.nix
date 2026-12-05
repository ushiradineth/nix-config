{
  config,
  lib,
  mylib,
  pkgs,
  ...
}: let
  revision = "5913e37fde76e5621d14c0f8b9f56ad0e1a5ff58";
  source = pkgs.fetchzip {
    url = "https://codeload.github.com/ushiradineth/shuclips/tar.gz/${revision}";
    extension = "tar.gz";
    hash = "sha256-YH7ACcy7/vMiU9SNtwNJWS3XbmXKPoyTVkJFMs90RmU=";
  };
  deps =
    pkgs.runCommand "shuclips-node-modules" {
      nativeBuildInputs = [pkgs.bun pkgs.cacert];
      outputHashMode = "recursive";
      outputHash = "sha256-Rfc11YJuoAFb09UyQ/Q9Y2LZEyvE1DhBcwjUoYuE8Qw=";
    } ''
      export HOME="$TMPDIR" BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache"
      cp ${source}/{package.json,bun.lock} .
      bun install --production --frozen-lockfile --ignore-scripts --no-progress --backend=copyfile --linker=hoisted
      mv node_modules "$out"
    '';
  app =
    pkgs.runCommand "shuclips-${builtins.substring 0 7 revision}" {
      nativeBuildInputs = [pkgs.bun];
    } ''
        export HOME="$TMPDIR"
        cp -r ${source}/{src,tsconfig.json} .
      cp -r ${deps} node_modules
        mkdir -p "$out/bin" "$out/share/shuclips"
        bun build --compile src/bin/main.ts --outfile="$out/bin/shuclips"
        cp -r src/db/migrations "$out/share/shuclips/"
    '';
  image = pkgs.dockerTools.buildLayeredImage {
    name = "shuclips";
    contents = pkgs.buildEnv {
      name = "shuclips-root";
      paths = [app pkgs.ffmpeg-headless pkgs.cacert];
      pathsToLink = ["/bin" "/etc/ssl/certs" "/share/shuclips"];
    };
    config = {
      Entrypoint = ["/bin/shuclips"];
      Cmd = ["server"];
      User = "10001:10001";
      Env = [
        "PATH=/bin"
        "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt"
        "SHUCLIPS_MIGRATIONS=/share/shuclips/migrations"
      ];
    };
  };
  state = "/srv/shuclips";
  data = "${state}/data";
  database = "${data}/db/shuclips.db";
  credentials = "${state}/credentials.env";
  mediaCredentials = "${state}/public-media.env";
  domain = config.environment.variables.SHUCLIPS_DOMAIN;
  port = config.ports.shuclips;
  mediaPort = config.ports.shuclipsMedia;
  certResolver = "shuclips-letsencrypt";
  existingAcme = config.services.traefik.staticConfigOptions.certificatesResolvers.letsencrypt.acme;
  route = mylib.traefikHelpers.mkTraefikRoute {
    name = "shuclips";
    inherit certResolver domain port;
    host = "127.0.0.1";
  };
in {
  imports = [
    (mylib.dockerHelpers.mkDatabaseDumpService {
      inherit pkgs;
      name = "shuclips";
      description = "Back up shuclips SQLite";
      containerDeps = ["shuclips"];
      dumpCommand = ''
        umask 077
        dump=$(mktemp "$BACKUP_DIR/.shuclips.XXXXXXXX")
        trap 'rm -f "$dump"' EXIT
        ${pkgs.sqlite}/bin/sqlite3 -readonly ${database} ".timeout 5000" ".backup $dump"
        ${pkgs.coreutils}/bin/mv -T "$dump" "$BACKUP_DIR/shuclips.db"
      '';
    })
  ];

  services.traefik.staticConfigOptions.certificatesResolvers.${certResolver}.acme =
    existingAcme
    // {
      storage = "/srv/traefik/data/shuclips-acme.json";
      dnsChallenge =
        builtins.removeAttrs existingAcme.dnsChallenge ["delayBeforeCheck" "disablePropagationCheck"]
        // {
          # Shupi cannot query authoritative DNS directly. Let's Encrypt still checks the TXT record.
          propagation = {
            delayBeforeChecks = 30;
            disableChecks = true;
          };
        };
    };
  services.traefik.dynamicConfigOptions.http = lib.recursiveUpdate route {
    routers.shuclips.middlewares = ["shuclips-tailnet-only"];
    routers.shuclips-legacy-worker = route.routers.shuclips // {
      rule = "Host(`sc.shupi.ushira.com`) && PathPrefix(`/worker/`)";
      middlewares = ["shuclips-tailnet-only"];
    };
    middlewares.shuclips-tailnet-only.ipAllowList.sourceRange = ["100.64.0.0/10" "fd7a:115c:a1e0::/48"];
  };

  systemd.services.shuclips-init = {
    description = "Initialize local shuclips storage and credentials";
    requiredBy = ["docker-shuclips.service"];
    before = ["docker-shuclips.service"];
    unitConfig.RequiresMountsFor = "/srv";
    path = [pkgs.coreutils pkgs.openssl];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      UMask = "0077";
    };
    script = ''
      set -euo pipefail
      if [[ -L ${state} || -L ${data} ]]; then
        echo 'shuclips storage paths must not be symbolic links.' >&2
        exit 1
      fi
      install -d -m 0700 -o root -g root ${state}
      install -d -m 0700 -o 10001 -g 10001 ${data}
      if [[ -f ${credentials} && -s ${credentials} && ! -L ${credentials} ]]; then
        exit 0
      fi
      if [[ -e ${credentials} || -L ${credentials} || -e ${database} ]]; then
        echo 'Restore the existing shuclips credentials before starting.' >&2
        exit 1
      fi
      temp=$(mktemp '${state}/.credentials.XXXXXXXX')
      trap 'rm -f "$temp"' EXIT
      api=$(openssl rand -hex 32)
      worker=$(openssl rand -hex 32)
      key=$(openssl rand -hex 32)
      printf 'SHUCLIPS_API_TOKEN=%s\nSHUCLIPS_WORKER_TOKEN=%s\nSHUCLIPS_TOKEN_KEY=%s\n' "$api" "$worker" "$key" > "$temp"
      mv -T "$temp" ${credentials}
    '';
  };

  systemd.services.shuclips-media-init = {
    description = "Initialize ShuClips signed media key";
    requiredBy = ["docker-shuclips.service"];
    requires = ["shuclips-init.service"];
    after = ["shuclips-init.service"];
    before = ["docker-shuclips.service"];
    path = [pkgs.coreutils pkgs.gnugrep pkgs.openssl];
    serviceConfig = {
      Type = "oneshot";
      UMask = "0077";
    };
    script = ''
      set -euo pipefail
      if [[ -e ${mediaCredentials} || -L ${mediaCredentials} ]]; then
        if [[ ! -L ${mediaCredentials} && -f ${mediaCredentials} && $(stat -c '%u:%g:%a' ${mediaCredentials}) == 0:0:600 ]] \
          && [[ $(wc -l < ${mediaCredentials}) == 1 ]] \
          && grep -qxE 'SHUCLIPS_LINK_KEY=[0-9a-f]{64}' ${mediaCredentials}; then
          exit 0
        fi
        echo 'Restore a valid root-owned 0600 ShuClips media env file before starting.' >&2
        exit 1
      fi
      temp=$(mktemp '${state}/.public-media.XXXXXXXX')
      trap 'rm -f "$temp"' EXIT
      key=$(openssl rand -hex 32)
      printf 'SHUCLIPS_LINK_KEY=%s\n' "$key" > "$temp"
      ln -T "$temp" ${mediaCredentials}
    '';
  };

  virtualisation.oci-containers.containers.shuclips = {
    image = "${image.imageName}:${image.imageTag}";
    imageFile = image;
    autoStart = true;
    pull = "never";
    ports = [
      "127.0.0.1:${toString port}:7432"
      # Cloudflare routes only signed-media paths to this listener.
      "127.0.0.1:${toString mediaPort}:7433"
    ];
    extraOptions = ["--cap-drop=ALL" "--security-opt=no-new-privileges" "--read-only" "--tmpfs=/tmp:rw,nosuid,nodev"];
    volumes = ["${data}:/data"];
    environment = {
      SHUCLIPS_BIND = "0.0.0.0";
      SHUCLIPS_DATA = "/data";
      SHUCLIPS_ORIGIN = "https://${domain}";
      SHUCLIPS_PUBLIC_ORIGIN = "https://cued.ushira.com";
      SHUCLIPS_PUBLIC_BIND = "0.0.0.0";
      SHUCLIPS_PUBLIC_PORT = "7433";
      SHUCLIPS_TIME_ZONE = config.time.timeZone;
    };
    environmentFiles = [credentials mediaCredentials];
  };

  services.restic.backups.app-data.paths = [credentials mediaCredentials];
}
