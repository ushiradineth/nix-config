# Plan Video on shupi

This module runs the dashboard and publishing services with local Supabase and file-backed S3
storage. It does not use Supabase Cloud or Cloudflare R2.

| Address                                 | Purpose                                           |
| --------------------------------------- | ------------------------------------------------- |
| `https://pv.shupi.ushira.com`           | Dashboard and application API                     |
| `https://pv-db.shupi.ushira.com`        | Supabase Auth, REST, Realtime and avatars         |
| `https://pv-bucket.shupi.ushira.com/s3` | Private media bucket, reached through signed URLs |

All three routes accept only Tailscale client addresses. Their DNS records must resolve to shupi's
Tailscale address, `100.74.32.50`. The existing Traefik configuration also generates `pv.shu`,
`pv-db.shu` and `pv-bucket.shu` redirects. The application still uses the full HTTPS addresses for
login and uploads.

TLS uses the dedicated `plan-video-letsencrypt` resolver and
`/srv/traefik/data/plan-video-acme.json`; existing websites keep their resolver and certificate
store. Outbound DNS queries on shupi do not reliably expose the public challenge TXT records, so
this resolver waits 30 seconds and skips the local propagation precheck. Let's Encrypt still
validates DNS ownership externally before issuing a certificate. HTTPS certificate verification
remains required.

PostgreSQL has no published port. The dashboard and Supabase gateway bind their published ports to
loopback. Upstream Node services use host networking because they listen and communicate on fixed
loopback ports. Traefik reaches the publisher through its gateway, not directly.

## Before activation

The module is imported automatically by `hosts/shupi/services/default.nix`. Activation and
deployment still require explicit approval. No service starts on shupi merely by adding these files.

Allow spare disk space and memory for building the ARM64 web image and running Supabase alongside
shupi's other services. The initial start downloads images and installs the app's locked npm
dependencies. It can take several minutes. This is a runtime Docker build, not a Nix-built
application image. Image tags include the complete build-context hash and a fingerprint of the
public anon key. Restarts reuse existing images; a new context or missing app image triggers a
build. Stopped initialization containers removed by Docker pruning use the retained database image.

Login emails reuse shupi's configured SMTP host, port and user, and the existing `resend-api-key`
agenix secret already used by Forgejo and Wakapi. The sender is `video@shupi.ushira.com`, following
the existing mail-domain convention. The service reads the decrypted secret only at runtime and
writes `/srv/plan-video/settings.env` with mode `0600`. Changes to the encrypted Resend secret
restart this service. No new secret or private flake input change is required.

Do not edit `settings.env`, put it in Git, or copy it into conversation. SMTP delivery has not been
tested against Resend; verify it with your own first-account confirmation after activation.

On the first start, `prepare.sh` generates `/srv/plan-video/credentials.env` with database, JWT, S3
and publisher encryption credentials. It keeps those values across restarts. It refuses to generate
replacements over an existing database without its credentials file. Never delete that file to reset
the service.

## First account

After authorized activation, inspect the service:

```bash
sudo systemctl status plan-video
sudo plan-video-compose ps
sudo journalctl -u plan-video --no-pager -n 80
```

Signup is invite-only in the UI, database, services and Auth hook. Add your own email before signing
up. Open a SQL prompt without putting the database password on the command line:

```bash
sudo plan-video-compose exec db psql -U postgres postgres
```

Run this SQL with your email:

```sql
insert into public.waitlist (email, invited_at)
values ('you@example.com', now())
on conflict (email) do update set invited_at = now();
```

Then sign up at the dashboard and confirm the email. To remove hosted-service plan limits for your
account and enable the admin page:

```sql
update public.user_data set access_level = 4
where id = (select id from auth.users where email = 'you@example.com');

insert into public.admins (user_id)
select id from auth.users where email = 'you@example.com'
on conflict do nothing;
```

The migration runner removes upstream's `reviewer@plan.video` invitation. It records a SHA-256
checksum for each applied migration and refuses changed historical migrations. Each migration and
its record commit in one transaction.

## Social accounts

The TikTok, YouTube, LinkedIn and X sign-in services are installed. Add your own developer-app
credentials to the corresponding file under `/srv/plan-video/config/`. The publisher also reads
`meta.env` for Instagram, Facebook and Threads. These files start empty, remain root-only, and are
not overwritten on restart. The generated `r2.env`, `publisher.env` and `gateway.env` are managed
files; do not edit them.

See the pinned upstream
[network setup documentation](https://github.com/plan-video/plan-video/tree/ef78b438f9b8d2ea5512e1e0f7e50095e2126d6c/apps/web/src/content/docs).
Once keys are provisioned, restart the stack:

```bash
sudo systemctl restart plan-video
```

Tailnet-only access is an intentional limitation. A browser on your tailnet can follow callbacks,
but provider validation, domain verification, and networks that fetch media from your server may
require public access. Those integrations are not ready merely because a developer key is present.
Do not remove the IP allowlist to make them work without deciding which routes may be public.

Bluesky app-password connections do not need a developer app. Server-side Bluesky OAuth is not
configured. AI, automatic captions, billing, MCP and Supabase's OAuth server are not enabled. They
need separate configuration; enabling the OAuth server also requires the upstream connector-token
hook before accepting agent tokens.

## Storage, backups and updates

Supabase Storage provides both avatar storage and the S3 protocol for the private `plan-video`
bucket. Files live under `/srv/plan-video/files`; bucket metadata lives in PostgreSQL.
`local-s3.patch` makes both upstream S3 clients use path-style requests and `us-east-1`. Nginx
preserves the signed Host and request path. There is no separate MinIO service or public bucket.

The existing Restic app-data job includes files, credentials, generated SMTP settings, generated app
settings and PostgreSQL's encryption-key configuration. `dump-plan-video-db` writes a custom-format
dump at 01:45, validates its archive listing, and moves it into `/var/backup/databases` for the
existing database backup job. Raw live PostgreSQL files are not part of the file backup. The dump
and file backup run at different times, so they are not an atomic snapshot of bucket metadata and
files.

Restore the credentials, database encryption configuration, file tree and database dump together.
Losing `TOKEN_KEY` means stored social-network logins cannot be decrypted. A dump and restore into
an empty database were verified in a disposable ARM64 stack, including matching account, post,
storage-object and migration counts. Restore with `supabase_admin` and preserve object ownership. A
complete host restore has not been tested on shupi.

The application source is pinned to `ef78b438f9b8d2ea5512e1e0f7e50095e2126d6c`; container images are
pinned by digest. Supabase component versions come from the official Docker configuration at
`a2e41ea71b65622ee64fc7a6e08030beea6e435d`. Updating the source requires a new source hash, checking
migrations and the local S3 patch, and updating the source-revision labels in this module. Image
tags change with the build context automatically. Do not update only one component without checking
compatibility.

The web image serves the modified app source, including upstream license files, at `/source.tar.gz`.
The application retains its AGPL-3.0 and MPL-2.0 notices. Plan Video's trademarks are not covered by
those licenses.

`plan-video-compose` is the operator command for this stack. Avoid `config` without `--quiet`, or
broad `inspect` output, because those commands can print credentials.

## Verification

Repository checks include `checks.<system>.shupi-plan-video` for host routing, tailnet restrictions,
loopback endpoints and backup wiring. Run `just fmt` and `just check`. New untracked files are
invisible to Git-backed Nix flakes until included in the source;
`nix flake check path:. --no-write-lock-file` includes them without staging other work.

Local validation uses a disposable Docker project with different host ports and state paths. Never
run upstream database tests against the live stack: they create accounts, alter access gates and
write scheduled posts. Do not run a publisher while those tests populate its queue.
