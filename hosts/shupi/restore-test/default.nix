{
  config,
  lib,
  pkgs,
  ...
}: let
  jobs = ["critical-data" "db-dumps" "app-data" "config"];
  containers = config.virtualisation.oci-containers.containers;
  settings = pkgs.writeText "shupi-restore-test.json" (builtins.toJSON {
    backups = lib.genAttrs jobs (name: let
      job = config.services.restic.backups.${name};
    in {
      inherit (job) repository passwordFile paths extraOptions;
      tags = map (lib.removePrefix "--tag=") (builtins.filter (lib.hasPrefix "--tag=") job.extraBackupArgs);
    });
    images = {
      "forgejo.sql" = containers.forgejo-db.image;
      "umami.sql" = containers.umami-db.image;
      "immich.sql" = containers.immich-postgres.image;
      "snapotter.dump" = containers.snapotter-postgres.image;
      "seafile.sql" = containers.seafile-db.image;
    };
    immichCommand = containers.immich-postgres.cmd;
    postgresBin = "${config.services.postgresql.package}/bin";
    postgresUser = "shupi-restore-test";
    workers = {
      postgres = ./postgres-worker.sh;
      mariadb = ./mariadb-worker.sh;
    };
  });
  command = pkgs.writeShellApplication {
    name = "shupi-restore-test";
    runtimeInputs = with pkgs; [bash coreutils util-linux systemd restic openssh python3 config.virtualisation.docker.package];
    text = ''
      exec python3 ${./restore-test.py} ${settings} "$@"
    '';
  };
in {
  environment.systemPackages = [command];
  users.groups.shupi-restore-test = {};
  users.users.shupi-restore-test = {
    isSystemUser = true;
    group = "shupi-restore-test";
    description = "Isolated backup restore rehearsal";
  };
}
