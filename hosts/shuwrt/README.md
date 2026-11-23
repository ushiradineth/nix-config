# shuwrt — Linksys MX2000

The router runs OpenWrt, not NixOS. Nix generates a configuration overlay and deployment tool from
`config.nix`. This captures the settings changed during initial setup, rather than replacing every
factory-generated file. Public WireGuard/PBR settings and the shupi firewall guard are included; the
WireGuard private key stays on the router.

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

WireGuard uses `sg-sin-wg-001` in Singapore. Only shupi (`192.168.1.17`) is selected by PBR; the
router's main default route and other clients remain on WAN. The old cached Pi identity was absent
from the Mullvad account; it was registered for router use and assigned new tunnel addresses. The
Mullvad daemon remains disabled on shupi. Installed packages include LuCI, `luci-app-nss`,
`kmod-wireguard`, `wireguard-tools`, `luci-proto-wireguard`, `pbr`, `luci-app-pbr`, and `curl`.
Matching WireGuard kernel packages were archived outside the repo.

Strict PBR enforcement is supplemented by `/etc/nftables.d/30-shupi-vpn.nft`: a MAC-based forwarding
guard runs before fw4's established-connection accept and blocks shupi from any routed egress except
the WireGuard interface. This covers both IP families; IPv6 internet routing for shupi is currently
disabled rather than independently tunneled. Shupi also cannot use the router's DNS proxy to bypass
its own tunneled resolver. LAN access remains available. Clear existing ECM acceleration entries
when changing this policy, before relying on the new guard for established flows.

Validated: shupi exits through Mullvad; a literal-IP HTTPS probe fails with WireGuard down; it also
fails with PBR stopped, with drops counted by the independent guard. An existing TCP download's
kernel `bytes_received` counter stayed at 1,756,106 across the outage while its application consumed
already-buffered data. Restoring the services restores Mullvad access. AdGuard Home, Tailscale, and
the Cloudflare tunnel remain active. A short Cloudflare transfer measured 77.704 Mbps down (25 MB)
and 36.215 Mbps up (10 MB); these include startup and a different path from the macOS benchmark, so
they do not establish maximum VPN throughput.

AdGuard Home remains on shupi. The existing application plus filter data exceed the router's safe
flash budget. Router DHCP still advertises its own DNS proxy; existing Tailscale DNS clients can
continue using shupi. Moving the full AdGuard installation needs a separate storage/memory plan.

## Unresolved stability finding

One unexpected router reboot occurred during `/etc/init.d/network restart` after installing the
WireGuard protocol helper. The owner confirmed no manual reboot. There was no retained panic or
pstore record, so the cause is unknown; this is not proof of a particular driver bug. Subsequent
network reloads and WireGuard/PBR stop/start tests succeeded, but the release is not yet established
as stable. Avoid full network restarts until investigated with persistent or serial logging. The
previous official image remains on partition 1 for recovery, with its known throughput regression. A
final controlled reboot restored NSS, Wi-Fi, WireGuard, PBR, and the firewall guard automatically.
