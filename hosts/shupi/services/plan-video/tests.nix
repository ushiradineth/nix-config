{
  pkgs,
  lib,
  host,
}: let
  http = host.services.traefik.dynamicConfigOptions.http;
  services = ["plan-video" "plan-video-db" "plan-video-bucket"];
  apiServices = map (name: "plan-video-${name}") ["publisher" "storage" "tiktok" "youtube" "linkedin" "x"];
  allServices = services ++ apiServices;
  resolvers = host.services.traefik.staticConfigOptions.certificatesResolvers;
  challenge = resolvers.plan-video-letsencrypt.acme.dnsChallenge;
in
  assert resolvers.letsencrypt.acme.storage == "/srv/traefik/data/acme.json";
  assert resolvers.plan-video-letsencrypt.acme.storage == "/srv/traefik/data/plan-video-acme.json";
  assert challenge.propagation.disableChecks;
  assert challenge.propagation.delayBeforeChecks == 30;
  assert challenge.resolvers == resolvers.letsencrypt.acme.dnsChallenge.resolvers;
  assert lib.all (name: http.routers.${name}.tls.certResolver == "plan-video-letsencrypt") allServices;
  assert lib.all (router: (router.tls.certResolver or "") != "plan-video-letsencrypt")
  (builtins.attrValues (lib.filterAttrs (name: _: !(builtins.elem name allServices)) http.routers));
  assert host.systemd.services.plan-video.serviceConfig.Type == "oneshot";
  assert builtins.elem "docker.service" host.systemd.services.plan-video.requires;
  assert lib.all (name: http.routers.${name}.middlewares == ["plan-video-tailnet-only"]) allServices;
  assert http.middlewares.plan-video-tailnet-only.ipAllowList.sourceRange == ["100.64.0.0/10" "fd7a:115c:a1e0::/48"];
  assert http.services.plan-video.loadBalancer.servers == [{url = "http://127.0.0.1:48031";}];
  assert http.services.plan-video-db.loadBalancer.servers == [{url = "http://127.0.0.1:48032";}];
  assert http.services.plan-video-bucket.loadBalancer.servers == [{url = "http://127.0.0.1:48033";}];
  assert http.services.plan-video-publisher.loadBalancer.servers == [{url = "http://127.0.0.1:8798";}];
  assert lib.all (port: !(builtins.elem port host.networking.firewall.allowedTCPPorts)) [48031 48032 48033 8794];
  assert builtins.elem "/srv/plan-video/files" host.services.restic.backups.app-data.paths;
  assert builtins.elem "/srv/plan-video/credentials.env" host.services.restic.backups.app-data.paths;
  assert builtins.elem "/var/backup/databases" host.services.restic.backups.db-dumps.paths;
  assert builtins.elem "plan-video.service" host.systemd.services.dump-plan-video-db.requires;
    pkgs.runCommand "shupi-plan-video" {
      nativeBuildInputs = [pkgs.bash pkgs.coreutils pkgs.openssl pkgs.shellcheck];
    } ''
      shellcheck ${./prepare.sh} ${./migrate.sh}
      export PLAN_VIDEO_STATE="$TMPDIR/state"
      bash ${./prepare.sh}
      cp "$PLAN_VIDEO_STATE/credentials.env" credentials.saved
      test "$(stat -c '%a' "$PLAN_VIDEO_STATE/credentials.env")" = 600
      test "$(stat -c '%a' "$PLAN_VIDEO_STATE/config/publisher.env")" = 600
      bash ${./prepare.sh}
      cmp credentials.saved "$PLAN_VIDEO_STATE/credentials.env"
      rm "$PLAN_VIDEO_STATE/credentials.env"
      mkdir "$PLAN_VIDEO_STATE/postgres"
      touch "$PLAN_VIDEO_STATE/postgres/PG_VERSION"
      if bash ${./prepare.sh} 2>missing-credentials.log; then
        echo 'Existing database must not receive replacement encryption keys' >&2
        exit 1
      fi
      touch "$out"
    ''
