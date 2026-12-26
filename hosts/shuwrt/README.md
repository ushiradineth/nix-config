# shuwrt — Linksys MX2000

The router runs OpenWrt, not NixOS. Nix generates a configuration overlay and deployment tool from
`config.nix`. This captures the settings changed during initial setup, rather than replacing every
factory-generated file. Public WireGuard/PBR settings and per-device firewall guards are included;
the WireGuard private key stays on the router.

## Commands

```sh
nix build .#shuwrt-config
nix run .#shuwrt -- plan
nix run .#shuwrt -- apply
```

Both commands accept SSH options followed by a destination, for example:

```sh
nix run .#shuwrt -- plan -p 12222 root@127.0.0.1
```

`plan` reads the live managed values and displays differences. `apply` first creates a private
`sysupgrade` backup under `~/.local/state/shuwrt/backups` (override with `SHUWRT_BACKUP_DIR`). It
stages changes separately, preserves unmanaged settings and credentials, validates the firewall,
then reloads affected services. Wi-Fi changes interrupt connections. Run `plan` again after
reconnecting. It does not automatically roll back a bad radio choice or a failed service reload; use
a wired connection for risky changes.

The deployment tool pins the router's verified public SSH host key. This also prevents connecting to
the other home router when both LANs use `192.168.1.1`. After a factory reset, verify the
replacement host key through a trusted connection before updating `sshHostKey` in `config.nix`.

The tool refuses a different board, firmware revision, section layout, LAN address, or pending UCI
changes. Firmware upgrades require reviewing these guards. Changes made in LuCI to managed values
appear as drift and are overwritten by the next apply. Changes to unmanaged values remain on the
router.

## Devices and VPN membership

Edit `devices.nix` to add a reservation or change a device's `mullvad` flag. The important addresses
are shared through `vars/default.nix`; other devices can use a literal address in `devices.nix`.

| Device | Reserved IPv4 | Mullvad   |
| ------ | ------------- | --------- |
| shupi  | 192.168.1.11  | Singapore |
| shu    | 192.168.1.12  | Off       |
| s25    | 192.168.1.13  | Off       |
| shuwin | 192.168.1.14  | Off       |

The dynamic pool is `.100–.199`. These are DHCP reservations: keep clients on DHCP. Renew their
leases or reconnect to obtain a changed address. Wireless devices must keep a stable per-network MAC
for `shusys`; forgetting the network or rotating the MAC can invalidate the reservation.

For example, add another important device with:

```nix
laptop = {
  ip = "192.168.1.15";
  mac = "02:11:22:33:44:55";
  mullvad = true;
};
```

Run `nix run .#shuwrt -- plan`, then `nix run .#shuwrt -- apply`. Setting `mullvad = true` generates
the MAC-based PBR policy, VPN firewall permission, IPv4/IPv6 WAN kill-switch, router-DNS bypass
block, and DHCP DNS option pointing to AdGuard on shupi. IPv6 internet for selected devices remains
blocked rather than separately tunneled. Setting it to `false` removes the VPN rules and DNS tag
while keeping the reservation. Deleting an entry removes both. Existing connections can need
reconnecting after a policy change; the deploy tool clears ECM acceleration entries after firewall
changes.

The `shuwrt_` section namespace in `dhcp`, `firewall`, and `pbr` belongs to this overlay. Stale
sections in that namespace are pruned; unrelated sections are preserved. The original bring-up
sections are also migrated automatically. Duplicate addresses/MACs and addresses overlapping the
dynamic pool were previously rejected by flake checks, which have been removed; check them by hand.
The tunnel endpoint and public key stay pinned to `sg-sin-wg-001`; device membership never selects
another country or relay.

## Provisioning and secrets

Firmware flashing, the initial LAN/WAN setup, the root password, installation of the SSH public key,
and Wi-Fi password entry were performed during bring-up. They remain prerequisites for this overlay.
This is not yet a factory-reset provisioner or an image builder, and it does not manage installed
APK packages.

Never add Wi-Fi keys, WireGuard private keys, password hashes, or full router backups here.
Generated files enter the readable Nix store. The deploy tool keeps existing credentials on the
router; backups contain them and must remain private. Store any future secret provisioning outside
the Nix store.

Firmware metadata pins the community NSS release `ipq50xx-2026.11.20`, installed on 2026-11-23:
[source and instructions](https://github.com/kuncy7/openwrt-nss-edma). NSS and Wi-Fi offload are
enabled. Kernel software/hardware flowtables are disabled because they bypass ECM classification and
prevent NSS acceleration. NSS supplies its own RPS and IRQ placement; generic packet steering stays
off.

The NSS image is on firmware partition 2. Partition 1 contains the previous official OpenWrt image;
the stock firmware image is saved separately on the Mac. This experimental release retains the
upstream fork's kernel debugging options. Remove them in a future build intended for everyday use.
Its matching kernel package repository is retained for only the newest three releases, so archive
needed kernel packages before it disappears. Firmware upgrades still require separate validation and
are not performed by this tool.

Current radio settings are UAE (`AE`), channel 11/HE20 and requested primary 36/HE160. Hostapd may
select primary 40 within the same 160 MHz block during its coexistence scan. This block uses DFS:
expect a radar check at startup and a channel change if radar is detected. Channel 149/HE80 was the
cleaner scan choice, but measured slower. Change both country codes to `LK` and rescan after moving
to Sri Lanka.

Sequential macOS `networkQuality -v` tests on 2026-11-23, without concurrent ping or downloads:

| Firmware/settings                              | Download Mbps | Upload Mbps |
| ---------------------------------------------- | ------------: | ----------: |
| Stock, 160 MHz                                 |       578.668 |     254.065 |
| Official OpenWrt with software offload, 80 MHz |       171.858 |      74.148 |
| NSS, 80 MHz                                    |       398.330 |     125.319 |
| NSS, 160 MHz                                   |       579.642 |     234.181 |

NSS acceleration counters increased under load; CPU stayed mostly 90–97% idle in the 160 MHz test.
Idle gateway ping averaged 3.323 ms and `1.1.1.1` averaged 8.104 ms, both with 0/30 lost. The Apple
endpoint is in India and its idle latency was about 335 ms, so its absolute responsiveness includes
a long internet path. These are individual samples, not guaranteed service rates.

## Mullvad and AdGuard

WireGuard uses `sg-sin-wg-001` in Singapore. Only shupi (`192.168.1.11`) is initially selected by
PBR; the router's main default route and other clients remain on WAN. The old cached Pi identity was
absent from the Mullvad account; it was registered for router use and assigned new tunnel addresses.
The Mullvad daemon remains disabled on shupi. Installed packages include LuCI, `luci-app-nss`,
`kmod-wireguard`, `wireguard-tools`, `luci-proto-wireguard`, `pbr`, `luci-app-pbr`, and `curl`.
Matching WireGuard kernel packages were archived outside the repo.

Strict PBR enforcement is supplemented by `/etc/nftables.d/30-shuwrt-vpn.nft`: a MAC-based
forwarding guard runs before fw4's established-connection accept and blocks selected devices from
routed egress except the WireGuard interface and the Cloudflare exception below. This covers both IP
families; IPv6 internet routing for shupi is disabled rather than independently tunneled. Shupi also
cannot use the router's DNS proxy to bypass its own tunneled resolver. LAN access remains available.
Clear existing ECM acceleration entries when changing this policy, before relying on the new guard
for established flows.

Shupi's Cloudflare Tunnel traffic takes direct WAN: TCP and UDP port `7844` to the
[published IPv4 tunnel endpoints](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/).
The exception precedes Shupi's general Mullvad rule. Cloudflare sees the WAN IP for these
connections. The exception does not add inbound forwarding.

Validated: shupi exits through Mullvad; a literal-IP HTTPS probe fails with WireGuard down; it also
fails with PBR stopped, with drops counted by the independent guard. An existing TCP download's
kernel `bytes_received` counter stayed at 1,756,106 across the outage while its application consumed
already-buffered data. Restoring the services restores Mullvad access. AdGuard Home, Tailscale, and
the Cloudflare tunnel remain active. A short Cloudflare transfer measured 77.704 Mbps down (25 MB)
and 36.215 Mbps up (10 MB); these include startup and a different path from the macOS benchmark, so
they do not establish maximum VPN throughput.

AdGuard Home remains on shupi. The existing application plus filter data exceed the router's safe
flash budget. Regular clients get the router's DNS proxy; selected VPN clients get shupi's AdGuard
address through a DHCP tag. Existing Tailscale DNS clients can continue using shupi. Moving the full
AdGuard installation needs a separate storage/memory plan.

## Monitoring and Homepage

`hosts/shupi/services/shuwrt-monitor` polls router health every minute. It uses a dedicated
read-only RPC account, with its runtime password and Homepage environment file in
`/var/lib/shuwrt-monitor` (root only). No admin password or credential value enters Nix or Git. The
router ACL allows system and interface status, read-only PBR policies, CPU counters, boot ID, and
the temperature sensor only; it cannot change configuration or read general files. Monitoring reads
VPN membership from the live managed policies, so changing membership does not require redeploying
shupi.

The script writes resource and WAN rate samples to shupi's existing VictoriaMetrics instance and
sends transitions to its local ntfy `alerts` topic. Thresholds are in the monitor's `default.nix`:
CPU above 85% or RAM available below 15% for five minutes; writable flash below 8 MiB for three
minutes; temperature above 85 C for five minutes; router/WAN/VPN failure for two minutes. Recovery
needs two healthy minutes, reminders wait six hours, and reboot events are reported. Singapore exit
checks run from shupi every five minutes while it is selected for VPN routing; failures are retried
every minute. It never changes the relay. Sensor readings that are unavailable are skipped.

The native OpenWrt Homepage card shows uptime and five-minute load average, not CPU percentage.
Additional cards use the collected metrics for CPU/RAM/flash and average WAN Mbps. Rates are based
on counters over the last polling interval, not speed tests or advertised Wi-Fi PHY rates.

During a full internet outage, local ntfy can cache an alert, but remote phone delivery depends on
internet returning. Shupi cannot report its own power failure; that needs an independent monitor.

For initial account provisioning, create the monitor runtime credentials on shupi, then install the
matching hashed RPC password on the router separately. The Nix overlay preserves that secret and
manages only the read ACL. Include `/usr/share/rpcd/acl.d/shuwrt-monitor.json` in the router's
`/etc/sysupgrade.conf` if carrying the integration across firmware upgrades.

## Unresolved stability finding

One unexpected router reboot occurred during `/etc/init.d/network restart` after installing the
WireGuard protocol helper. The owner confirmed no manual reboot. There was no retained panic or
pstore record, so the cause is unknown; this is not proof of a particular driver bug. Subsequent
network reloads and WireGuard/PBR stop/start tests succeeded, but the release is not yet established
as stable. Avoid full network restarts until investigated with persistent or serial logging. The
previous official image remains on partition 1 for recovery, with its known throughput regression. A
final controlled reboot restored NSS, Wi-Fi, WireGuard, PBR, and the firewall guard automatically.
