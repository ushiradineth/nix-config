{
  config,
  lib,
  mylib,
  pkgs,
  ...
}: let
  state = "/srv/plan-video";
  certResolver = "plan-video-letsencrypt";
  existingAcme = config.services.traefik.staticConfigOptions.certificatesResolvers.letsencrypt.acme;
  apiPorts = {
    publisher = 8798;
    storage = 8788;
    tiktok = 8789;
    youtube = 8790;
    linkedin = 8795;
    x = 8797;
  };
  source = pkgs.fetchzip {
    url = "https://github.com/plan-video/plan-video/archive/ef78b438f9b8d2ea5512e1e0f7e50095e2126d6c.tar.gz";
    sha256 = "07v72drp1g905bgcxbzrgan39hmhb84x4ka0wjrjciqhmbkbhm75";
  };
  context = pkgs.runCommand "plan-video-context-ef78b43" {} ''
    mkdir -p "$out"
    cp -r ${source} "$out/source"
    cp ${./Dockerfile} "$out/Dockerfile"
    cp ${./local-s3.patch} "$out/local-s3.patch"
    cp ${./supabase.yaml} "$out/supabase.yaml"
    cp ${./app.yaml} "$out/app.yaml"
    cp ${./api.conf} "$out/api.conf"
    cp ${./web.conf} "$out/web.conf"
    cp ${./migrate.sh} "$out/migrate.sh"
    cp -r ${./init-db} "$out/init-db"
  '';
  composeCommand = pkgs.writeShellScriptBin "plan-video-compose" ''
    set -euo pipefail
    export PATH=${lib.makeBinPath [config.virtualisation.docker.package pkgs.coreutils pkgs.gawk]}:$PATH
    anon_hash=$(awk -F= '$1 == "ANON_KEY" { print $2 }' ${state}/credentials.env | sha256sum | cut -c 1-12)
    export APP_IMAGE_TAG="${builtins.baseNameOf context}-$anon_hash"
    exec ${pkgs.docker-compose}/bin/docker-compose --project-name plan-video --project-directory ${context} --env-file ${state}/credentials.env --env-file ${state}/settings.env -f ${context}/supabase.yaml -f ${context}/app.yaml "$@"
  '';
  compose = "${composeCommand}/bin/plan-video-compose";
  route = name: domain: port:
    lib.recursiveUpdate (mylib.traefikHelpers.mkTraefikRoute {
      inherit name domain port certResolver;
      host = "127.0.0.1";
    }) {
      routers.${name}.middlewares = ["plan-video-tailnet-only"];
    };
in {
  ports = {
    planVideo = 48031;
    planVideoDb = 48032;
    planVideoBucket = 48033;
  };

  environment.variables = {
    PLAN_VIDEO_DOMAIN = "pv.shupi.ushira.com";
    PLAN_VIDEO_DB_DOMAIN = "pv-db.shupi.ushira.com";
    PLAN_VIDEO_BUCKET_DOMAIN = "pv-bucket.shupi.ushira.com";
  };

  environment.systemPackages = [composeCommand];
  systemd.tmpfiles.rules = ["d ${state} 0700 root root -"];

  systemd.services.plan-video = {
    description = "Shu Video (self-hosted Plan Video, Supabase and local S3)";
    wantedBy = ["multi-user.target"];
    after = ["docker.service" "network-online.target"];
    wants = ["network-online.target"];
    requires = ["docker.service"];
    path = [pkgs.coreutils pkgs.openssl config.virtualisation.docker.package];
    restartTriggers = [config.age.secrets.resend-api-key.file];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      TimeoutStartSec = "45min";
      TimeoutStopSec = "20min";
      UMask = "0077";
    };
    preStart = ''
      ${pkgs.bash}/bin/bash ${./prepare.sh}
      smtp_password="$(tr -d '\r\n' < ${config.age.secrets.resend-api-key.path})"
      test -n "$smtp_password"
      printf "SMTP_HOST=%s\\nSMTP_PORT=%s\\nSMTP_USER=%s\\nSMTP_PASS='%s'\\nSMTP_ADMIN_EMAIL=%s\\n" \
        ${lib.escapeShellArg config.environment.variables.SMTP_HOST} \
        ${lib.escapeShellArg config.environment.variables.SMTP_PORT} \
        ${lib.escapeShellArg config.environment.variables.SMTP_USER} \
        "$smtp_password" \
        ${lib.escapeShellArg "video@${config.environment.variables.EMAIL_DOMAIN}"} > ${state}/settings.env
      chmod 0600 ${state}/settings.env
      ${compose} config --quiet
      missing=0
      for image in $(${compose} config --images | ${pkgs.gnugrep}/bin/grep '^plan-video-'); do
        if ! docker image inspect "$image" >/dev/null 2>&1; then
          missing=1
        fi
      done
      if [ "$missing" = 1 ]; then
        ${compose} --parallel 1 build publisher web
      fi
    '';
    script = ''
      ${compose} up --detach --wait --wait-timeout 180
    '';
    preStop = ''
      ${compose} stop --timeout 960 publisher
    '';
    postStop = ''
      ${compose} stop --timeout 60
    '';
  };

  services.traefik.staticConfigOptions.certificatesResolvers.${certResolver}.acme =
    existingAcme
    // {
      storage = "/srv/traefik/data/plan-video-acme.json";
      dnsChallenge =
        builtins.removeAttrs existingAcme.dnsChallenge ["delayBeforeCheck" "disablePropagationCheck"]
        // {
          propagation = {
            delayBeforeChecks = 30;
            # DNS interception hides TXT records locally; ACME validates them externally.
            disableChecks = true;
          };
        };
    };

  services.traefik.dynamicConfigOptions.http = lib.mkMerge [
    (route "plan-video" config.environment.variables.PLAN_VIDEO_DOMAIN config.ports.planVideo)
    (route "plan-video-db" config.environment.variables.PLAN_VIDEO_DB_DOMAIN config.ports.planVideoDb)
    (route "plan-video-bucket" config.environment.variables.PLAN_VIDEO_BUCKET_DOMAIN config.ports.planVideoBucket)
    {
      middlewares.plan-video-tailnet-only.ipAllowList.sourceRange = [
        "100.64.0.0/10"
        "fd7a:115c:a1e0::/48"
      ];
      routers = lib.mapAttrs' (name: _:
        lib.nameValuePair "plan-video-${name}" {
          rule = "Host(`${config.environment.variables.PLAN_VIDEO_DOMAIN}`) && PathPrefix(`/api/${name}`)";
          entryPoints = ["websecure"];
          tls.certResolver = certResolver;
          middlewares = ["plan-video-tailnet-only"];
          service = "plan-video-${name}";
          priority = 100;
        })
      apiPorts;
      services = lib.mapAttrs' (name: port:
        lib.nameValuePair "plan-video-${name}" {
          loadBalancer.servers = [{url = "http://127.0.0.1:${toString port}";}];
        })
      apiPorts;
    }
  ];

  systemd.services.dump-plan-video-db = {
    description = "Dump Plan Video PostgreSQL database";
    after = ["plan-video.service"];
    requires = ["plan-video.service"];
    onFailure = ["notify-backup-failure@plan-video.service"];
    path = [config.virtualisation.docker.package];
    serviceConfig.Type = "oneshot";
    script = ''
      set -euo pipefail
      umask 0077
      ${compose} exec -T db pg_dump -U supabase_admin --format=custom postgres > /var/backup/databases/plan-video.dump.tmp
      ${compose} exec -T db pg_restore --list < /var/backup/databases/plan-video.dump.tmp > /dev/null
      mv /var/backup/databases/plan-video.dump.tmp /var/backup/databases/plan-video.dump
    '';
  };
  systemd.timers.dump-plan-video-db = {
    wantedBy = ["timers.target"];
    timerConfig = {
      OnCalendar = "*-*-* 01:45:00";
      Persistent = true;
    };
  };
  services.restic.backups.app-data.paths = [
    "${state}/files"
    "${state}/db-config"
    "${state}/config"
    "${state}/credentials.env"
    "${state}/settings.env"
  ];
}
