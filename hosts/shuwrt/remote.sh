#!/bin/sh
# Generated substitutions contain public configuration only.
set -eu
mode=${1:-plan}
case "$mode" in plan | apply) ;; *) exit 2 ;; esac
fail() {
  echo "$*" >&2
  exit 1
}
board=$(ubus call system board | jsonfilter -e '@.board_name')
revision=$(ubus call system board | jsonfilter -e '@.release.revision')
[ "$board" = @BOARD@ ] || fail 'Wrong router board; refusing.'
[ "$revision" = @REVISION@ ] || fail 'Firmware revision changed; review the configuration first.'

packages='system dhcp dropbear network nss wireless firewall pbr rpcd'
for package in $packages; do
  [ -z "$(uci -q changes "$package")" ] || fail "Pending UCI changes in $package; save or revert them first."
done
require() {
  actual=$(uci -q get "$1" || true)
  [ "$actual" = "$2" ] || fail "Unexpected $1; initial provisioning or schema review required."
}
@GUARDS@

work=
installed=0
locked=0
cleanup() {
  if [ "$installed" = 1 ]; then
    for package in $packages; do cp -p "$work/original/$package" "/etc/config/$package"; done
    while IFS= read -r path; do
      if [ -f "$work/original-files$path" ]; then cp -p "$work/original-files$path" "$path"; else rm -f "$path"; fi
    done <"$work/changed-files"
    echo 'Validation failed; original configuration files restored.' >&2
  fi
  if [ -n "$work" ]; then
    rm -rf "$work"
  fi
  if [ "$locked" = 1 ]; then rmdir /tmp/shuwrt-config.lock; fi
}
trap cleanup EXIT
if [ "$mode" = apply ]; then
  command -v setsid >/dev/null || fail 'setsid is required for detached service reloads.'
  [ -s /etc/dropbear/authorized_keys ] || fail 'SSH key provisioning required.'
  private_key=$(uci -q get network.wgmullvad.private_key || true)
  [ "${#private_key}" = 44 ] || fail 'Provision the Mullvad private key separately first.'
  unset private_key
  for iface in default_radio0 default_radio1; do
    key=$(uci -q get "wireless.$iface.key" || true)
    [ "${#key}" -ge 8 ] || fail 'Set Wi-Fi credentials locally before applying.'
    unset key
  done
  mkdir /tmp/shuwrt-config.lock || fail 'Another deployment is running.'
  locked=1
  umask 077
  work=$(mktemp -d /tmp/shuwrt-config.XXXXXX)
  mkdir "$work/original" "$work/config" "$work/changes" "$work/empty-changes"
  mkdir "$work/original-files" "$work/files"
  : >"$work/changed-files"
  for package in $packages; do
    cp -p "/etc/config/$package" "$work/original/$package"
    cp -p "/etc/config/$package" "$work/config/$package"
  done
fi
count=0
remove_section() {
  actual=$(uci -q get "$1" || true)
  [ -n "$actual" ] || return 0
  [ "$actual" = "$2" ] || fail "Unexpected section type in $1; refusing deletion."
  printf '%s: remove managed section\n' "$1"
  count=$((count + 1))
  if [ "$mode" = apply ]; then
    uci -c "$work/config" -t "$work/changes" delete "$1"
    touch "$work/changed.${1%%.*}"
  fi
}
prune_sections() {
  wanted_sections=@MANAGED_NAMES@
  for package in dhcp firewall pbr; do
    # shuwrt_ is reserved for this overlay; unrelated sections are untouched.
    for section in $(uci show "$package" | sed -n "s/^\\($package\\.shuwrt_[^.]*\\)=[^=]*$/\\1/p"); do
      case " $wanted_sections " in
      *" $section "*) ;;
      *) remove_section "$section" "$(uci get "$section")" ;;
      esac
    done
  done
}
manage_section() {
  actual=$(uci -q get "$1" || true)
  [ -z "$actual" ] || [ "$actual" = "$2" ] || fail "Unexpected section type in $1."
  manage "$1" "$2"
  # Remove the marker used before ownership moved to the reserved namespace.
  if [ -n "$(uci -q get "$1.shuwrt_managed" || true)" ]; then
    printf '%s: remove obsolete ownership marker\n' "$1"
    count=$((count + 1))
    if [ "$mode" = apply ]; then
      uci -c "$work/config" -t "$work/changes" delete "$1.shuwrt_managed"
      touch "$work/changed.${1%%.*}"
    fi
  fi
}
prioritize_pbr_policy() {
  # PBR appends rules in UCI policy order; an existing catch-all must not win.
  first_policy=$(uci -q show pbr | sed -n '/^pbr\.[^.]*=policy$/{s/=policy$//;p;q;}')
  [ "$first_policy" != "$1" ] || return 0
  printf '%s: move before other PBR policies\n' "$1"
  count=$((count + 1))
  if [ "$mode" = apply ]; then
    uci -c "$work/config" -t "$work/changes" reorder "$1=0"
    touch "$work/changed.pbr"
  fi
}
manage() {
  actual=$(uci -q get "$1" || true)
  if [ "$actual" != "$2" ]; then
    printf '%s: %s -> %s\n' "$1" "${actual:-<unset>}" "$2"
    count=$((count + 1))
    if [ "$mode" = apply ]; then
      uci -c "$work/config" -t "$work/changes" set "$1=$2"
      touch "$work/changed.${1%%.*}"
    fi
  fi
}
manage_list() {
  actual=$(uci -q get "$1" || true)
  if [ "$actual" != "$2" ]; then
    printf '%s: %s -> %s\n' "$1" "${actual:-<unset>}" "$2"
    count=$((count + 1))
    if [ "$mode" = apply ]; then
      uci -c "$work/config" -t "$work/changes" -q delete "$1" || true
      set -f
      for value in $2; do uci -c "$work/config" -t "$work/changes" add_list "$1=$value"; done
      set +f
      touch "$work/changed.${1%%.*}"
    fi
  fi
}
manage_file() {
  # Only public nftables snippets belong in this overlay.
  case "$1" in /etc/nftables.d/*.nft | /usr/share/rpcd/acl.d/*.json) ;; *) fail 'Unsupported managed file path.' ;; esac
  if ! printf '%s' "$2" | cmp -s "$1" -; then
    printf '%s: content differs\n' "$1"
    count=$((count + 1))
    if [ "$mode" = apply ]; then
      mkdir -p "$work/original-files$(dirname "$1")" "$work/files$(dirname "$1")"
      if [ -f "$1" ]; then cp -p "$1" "$work/original-files$1"; fi
      printf '%s' "$2" >"$work/files$1"
      printf '%s\n' "$1" >>"$work/changed-files"
      case "$1" in /etc/nftables.d/*) touch "$work/changed.firewall" ;; *) touch "$work/changed.rpcd" ;; esac
    fi
  fi
}
remove_file() {
  case "$1" in /etc/nftables.d/*.nft) ;; *) fail 'Unsupported file deletion.' ;; esac
  [ -f "$1" ] || return 0
  printf '%s: remove obsolete managed file\n' "$1"
  count=$((count + 1))
  if [ "$mode" = apply ]; then
    mkdir -p "$work/original-files$(dirname "$1")"
    cp -p "$1" "$work/original-files$1"
    printf '%s\n' "$1" >>"$work/changed-files"
    touch "$work/changed.firewall"
  fi
}
prune_sections
@LEGACY@
@SECTIONS@
@SETTINGS@
@LISTS@
@FIRST_PBR_POLICY@
@FILES@
@REMOVED_FILES@
printf '%s managed settings differ.\n' "$count"
[ "$mode" = apply ] && [ "$count" -gt 0 ] || exit 0
for package in $packages; do
  if [ -f "$work/changed.$package" ]; then
    uci -c "$work/config" -t "$work/changes" export "$package" >"$work/expected.$package"
    uci -c "$work/config" -t "$work/changes" commit "$package"
    # Verify the files themselves, independently of the staged delta directory.
    uci -c "$work/config" -t "$work/empty-changes" export "$package" >"$work/committed.$package"
    cmp -s "$work/expected.$package" "$work/committed.$package" || fail "Staged $package did not commit."
  fi
done
# Keep the originals until the installed firewall passes its own validator.
installed=1
for package in $packages; do
  if [ -f "$work/changed.$package" ]; then cp -p "$work/config/$package" "/etc/config/$package"; fi
done
while IFS= read -r path; do
  if [ -f "$work/files$path" ]; then cp -p "$work/files$path" "$path"; else rm -f "$path"; fi
done <"$work/changed-files"
fw4 check || fail 'Firewall validation failed.'
installed=0

# Finish the SSH response before reloading Wi-Fi or SSH itself.
reload="$work/reload.sh"
printf '#!/bin/sh\nset -e\nsleep 2\n' >"$reload"
for package in $packages; do
  [ -f "$work/changed.$package" ] || continue
  case "$package" in
  system) echo '/etc/init.d/system reload' >>"$reload" ;;
  dhcp) echo '/etc/init.d/dnsmasq restart' >>"$reload" ;;
  firewall) echo '/etc/init.d/firewall reload; echo 1 > /sys/kernel/debug/ecm/ecm_db/defunct_all' >>"$reload" ;;
  dropbear) echo '/etc/init.d/dropbear reload' >>"$reload" ;;
  network) echo '/etc/init.d/network reload; /etc/init.d/packet_steering reload' >>"$reload" ;;
  nss) echo '/etc/init.d/nss restart; /etc/init.d/firewall reload' >>"$reload" ;;
  wireless) echo 'wifi reload; /etc/init.d/firewall reload' >>"$reload" ;;
  pbr) echo '/etc/init.d/pbr restart' >>"$reload" ;;
  rpcd) echo '/etc/init.d/rpcd restart' >>"$reload" ;;
  esac
done
# Copy out of the staging directory so the EXIT trap can remove secret copies.
cp "$reload" /tmp/shuwrt-reload.sh
setsid sh /tmp/shuwrt-reload.sh </dev/null >/tmp/shuwrt-reload.log 2>&1 &
echo 'Configuration saved; service reload queued. Reconnect and run plan to verify.'
