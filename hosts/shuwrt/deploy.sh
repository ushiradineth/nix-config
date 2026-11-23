# shellcheck shell=bash
# Included in a Nix writeShellApplication; remote_script is supplied by Nix.
: "${remote_script:?Nix-generated remote script is required}"
: "${router_known_hosts:?Pinned router host key is required}"
mode=${1:-plan}
if (($#)); then shift; fi
case "$mode" in
plan | apply) ;;
*)
  echo 'Usage: shuwrt [plan|apply] [SSH options] [user@router]' >&2
  exit 2
  ;;
esac
if (($# == 0)); then set -- root@192.168.1.1; fi

ssh_options=(-o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=yes
  -o HostKeyAlias=mx2000-openwrt -o "UserKnownHostsFile=$router_known_hosts")
ssh "${ssh_options[@]}" "$@" sh -s -- plan <"$remote_script"
if [[ $mode == plan ]]; then exit 0; fi

# Backups contain credentials: never put them in the repo or the Nix store.
umask 077
backup_dir=${SHUWRT_BACKUP_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/shuwrt/backups}
mkdir -p "$backup_dir"
backup=$(mktemp --suffix=.tar.gz "$backup_dir/config-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
if ! ssh "${ssh_options[@]}" "$@" sysupgrade -b - >"$backup" || ! gzip -t "$backup"; then
  rm -f "$backup"
  echo 'Backup failed; router configuration was not changed.' >&2
  exit 1
fi
echo "Protected backup: $backup"
ssh "${ssh_options[@]}" "$@" sh -s -- apply <"$remote_script"
