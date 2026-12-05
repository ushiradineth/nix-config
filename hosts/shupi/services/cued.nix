{
  config,
  lib,
  mylib,
  pkgs,
  ...
}: let
  revision = "3a1cb6c7ac946ec5db0931a3153307f0fdade3b0";
  source = pkgs.fetchzip {
    url = "https://codeload.github.com/ushiradineth/cued/tar.gz/${revision}";
    extension = "tar.gz";
    hash = "sha256-lJDKpf6dUeW75+5BmYhE/uaPspE/GL/2V68UEnRUnSI=";
  };
  deps =
    pkgs.runCommand "cued-node-modules" {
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
    pkgs.runCommand "cued-${builtins.substring 0 7 revision}" {
      nativeBuildInputs = [pkgs.bun];
    } ''
        export HOME="$TMPDIR"
        cp -r ${source}/{src,tsconfig.json} .
      cp -r ${deps} node_modules
        mkdir -p "$out/bin" "$out/share/cued"
        bun build --compile src/bin/main.ts --outfile="$out/bin/cued"
        cp -r src/db/migrations "$out/share/cued/"
    '';
  image = pkgs.dockerTools.buildLayeredImage {
    name = "cued";
    contents = pkgs.buildEnv {
      name = "cued-root";
      paths = [app pkgs.ffmpeg-headless pkgs.cacert];
      pathsToLink = ["/bin" "/etc/ssl/certs" "/share/cued"];
    };
    config = {
      Entrypoint = ["/bin/cued"];
      Cmd = ["server"];
      User = "10001:10001";
      Env = [
        "PATH=/bin"
        "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt"
        "CUED_MIGRATIONS=/share/cued/migrations"
      ];
    };
  };
  state = "/srv/cued";
  data = "${state}/data";
  database = "${data}/db/cued.db";
  credentials = "${state}/credentials.env";
  mediaCredentials = "${state}/public-media.env";
  domain = config.environment.variables.CUED_DOMAIN;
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
      name = "cued";
      description = "Back up Cued SQLite";
      containerDeps = ["cued"];
      dumpCommand = ''
        umask 077
        dump=$(mktemp "$BACKUP_DIR/.cued.XXXXXXXX")
        trap 'rm -f "$dump"' EXIT
        ${pkgs.sqlite}/bin/sqlite3 -readonly ${database} ".timeout 5000" ".backup $dump"
        ${pkgs.coreutils}/bin/mv -T "$dump" "$BACKUP_DIR/cued.db"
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
    middlewares.shuclips-tailnet-only.ipAllowList.sourceRange = ["100.64.0.0/10" "fd7a:115c:a1e0::/48"];
  };

  systemd.services.cued-init = {
    description = "Initialize local Cued storage and credentials";
    requiredBy = ["docker-cued.service"];
    before = ["docker-cued.service"];
    unitConfig.RequiresMountsFor = "/srv";
    path = [pkgs.coreutils pkgs.openssl];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      UMask = "0077";
    };
    script = ''
      set -euo pipefail
      if [[ -e /srv/shuclips || -L /srv/shuclips ]]; then
        echo 'Migrate /srv/shuclips to /srv/cued before starting.' >&2
        exit 1
      fi
      if [[ -L ${state} || -L ${data} ]]; then
        echo 'Cued storage paths must not be symbolic links.' >&2
        exit 1
      fi
      install -d -m 0700 -o root -g root ${state}
      install -d -m 0700 -o 10001 -g 10001 ${data}
      if [[ -f ${credentials} && -s ${credentials} && ! -L ${credentials} ]]; then
        exit 0
      fi
      if [[ -e ${credentials} || -L ${credentials} || -e ${database} ]]; then
        echo 'Restore the existing Cued credentials before starting.' >&2
        exit 1
      fi
      temp=$(mktemp '${state}/.credentials.XXXXXXXX')
      trap 'rm -f "$temp"' EXIT
      api=$(openssl rand -hex 32)
      worker=$(openssl rand -hex 32)
      key=$(openssl rand -hex 32)
      printf 'CUED_API_TOKEN=%s\nCUED_WORKER_TOKEN=%s\nCUED_TOKEN_KEY=%s\n' "$api" "$worker" "$key" > "$temp"
      mv -T "$temp" ${credentials}
    '';
  };

  systemd.services.cued-media-init = {
    description = "Initialize Cued signed media key";
    requiredBy = ["docker-cued.service"];
    requires = ["cued-init.service"];
    after = ["cued-init.service"];
    before = ["docker-cued.service"];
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
          && grep -qxE 'CUED_LINK_KEY=[0-9a-f]{64}' ${mediaCredentials}; then
          exit 0
        fi
        echo 'Restore a valid root-owned 0600 Cued media env file before starting.' >&2
        exit 1
      fi
      temp=$(mktemp '${state}/.public-media.XXXXXXXX')
      trap 'rm -f "$temp"' EXIT
      key=$(openssl rand -hex 32)
      printf 'CUED_LINK_KEY=%s\n' "$key" > "$temp"
      ln -T "$temp" ${mediaCredentials}
    '';
  };

  virtualisation.oci-containers.containers.cued = {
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
      CUED_BIND = "0.0.0.0";
      CUED_DATA = "/data";
      CUED_ORIGIN = "https://${domain}";
      CUED_PUBLIC_ORIGIN = "https://cued.ushira.com";
      CUED_PUBLIC_BIND = "0.0.0.0";
      CUED_PUBLIC_PORT = "7433";
      CUED_TIME_ZONE = config.time.timeZone;
    };
    environmentFiles = [credentials mediaCredentials];
  };

  services.restic.backups.app-data.paths = [credentials mediaCredentials];
}
