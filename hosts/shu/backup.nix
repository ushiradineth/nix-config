{
  pkgs,
  config,
  mysecrets,
  hostname,
  myvars,
  ...
}: let
  home = "/Users/${myvars.username}";
  destination = "shu@shupi";
  repository = "sftp://${destination}//srv/backups/shu-code";
  latestSnapshot = import ../../lib/latest-shu-code-snapshot.nix {inherit pkgs;};
  logFile = "${home}/Library/Logs/restic-backup-code.log";

  backupScript = pkgs.writeShellScript "restic-backup-code" ''
    set -euo pipefail

    TAILSCALE="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
    SSH_ARGS=(-i "${home}/.ssh/shu" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=5
      -o ServerAliveInterval=15 -o ServerAliveCountMax=2)
    RESTIC_ARGS=(
      -r "${repository}"
      --password-file "${config.age.secrets.restic-password.path}"
      -o "sftp.command=/usr/bin/ssh ''${SSH_ARGS[*]} ${destination} -s sftp"
    )

    log() {
      printf '[%s] %s\n' "$(/bin/date)" "$*"
    }

    restic_cmd() {
      ${pkgs.restic}/bin/restic "''${RESTIC_ARGS[@]}" "$@"
    }

    reachable() {
      /usr/bin/ssh "''${SSH_ARGS[@]}" ${destination} true >/dev/null
    }

    tailscale() {
      ${pkgs.coreutils}/bin/timeout --kill-after=5s 20s "$TAILSCALE" "$@"
    }

    if ! reachable; then
      if [ -x "$TAILSCALE" ] && [ "$(tailscale status --json | ${pkgs.jq}/bin/jq -r '.BackendState')" = Stopped ]; then
        log "Starting Tailscale for the backup"
        trap 'tailscale down || log "Could not restore Tailscale to stopped"' EXIT
        trap 'exit 143' TERM
        # A flagless up resumes the existing profile without changing its preferences.
        if ! tailscale up; then
          log "Tailscale could not connect; will retry on the next check"
          exit 1
        fi
      fi
      if ! reachable; then
        log "shupi is unreachable; will retry on the next check"
        exit 1
      fi
    fi

    if ! SNAPSHOT_EPOCH=$(${latestSnapshot} "''${RESTIC_ARGS[@]}"); then
      log "Could not list shu-code snapshots; will retry on the next check"
      exit 1
    fi

    if [ -n "$SNAPSHOT_EPOCH" ]; then
      AGE_HOURS=$(( ($(/bin/date +%s) - SNAPSHOT_EPOCH) / 3600 ))

      if [ "$AGE_HOURS" -lt 24 ]; then
        log "Last backup is ''${AGE_HOURS}h old (< 24h), no backup needed"
        exit 0
      fi
      log "Last backup is ''${AGE_HOURS}h old (>= 24h), starting backup..."
    else
      log "No snapshots found, starting backup..."
    fi

    log "=== Backup started ==="

    # Only atomically published, verified completed app bundles. Never walk the app's live
    # PostgreSQL/native SQLite/profile credentials or its incomplete preparation directory.
    BACKUP_SOURCES=("${home}/Code")
    APP_ARCHIVE_ROOT="${home}/Library/Application Support/agent-platform/offhost-ready"
    if [ -d "$APP_ARCHIVE_ROOT" ] && [ ! -L "$APP_ARCHIVE_ROOT" ]; then
      BACKUP_SOURCES+=("$APP_ARCHIVE_ROOT")
    fi

    restic_cmd unlock
    restic_cmd backup \
      "''${BACKUP_SOURCES[@]}" \
      --tag=shu-code \
      --tag=macos \
      --tag=automated \
      --exclude="**/node_modules" \
      --exclude="**/.next" \
      --exclude="**/dist" \
      --exclude="**/build" \
      --exclude="**/out" \
      --exclude="**/.output" \
      --exclude="**/.nuxt" \
      --exclude="**/.cache" \
      --exclude="**/.git" \
      --exclude="**/.svn" \
      --exclude="**/__pycache__" \
      --exclude="**/target" \
      --exclude="**/venv" \
      --exclude="**/.venv" \
      --exclude="**/env" \
      --exclude="**/.env" \
      --exclude="**/vendor" \
      --exclude="**/pkg" \
      --exclude="**/.idea" \
      --exclude="**/.vscode" \
      --exclude="**/.DS_Store" \
      --exclude="**/thumbs.db" \
      --exclude="**/tmp" \
      --exclude="**/temp" \
      --exclude="**/*.log" \
      --exclude="**/*.tmp"

    restic_cmd forget \
      --keep-daily 7 \
      --keep-weekly 4 \
      --keep-monthly 3 \
      --tag=shu-code \
      --prune

    log "=== Backup completed ==="
  '';
in {
  age.secrets.restic-password = {
    file = "${mysecrets}/${hostname}/restic-password.age";
    owner = myvars.username;
    mode = "0400";
  };

  environment.systemPackages = [pkgs.restic];

  home-manager.users.${myvars.username}.launchd.agents.restic-backup-code = {
    enable = true;
    config = {
      Label = "com.restic.backup-code";
      ProgramArguments = ["${backupScript}"];
      RunAtLoad = true;
      # Unlike StartInterval, missed calendar ticks coalesce on wake.
      StartCalendarInterval = map (Minute: {inherit Minute;}) [0 15 30 45];
      StandardOutPath = logFile;
      StandardErrorPath = logFile;
    };
  };
}
