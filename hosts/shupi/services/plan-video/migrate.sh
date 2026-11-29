#!/usr/bin/env bash
set -euo pipefail
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA IF NOT EXISTS plan_video_deploy;
REVOKE ALL ON SCHEMA plan_video_deploy FROM PUBLIC;
CREATE TABLE IF NOT EXISTS plan_video_deploy.migrations (
  name text PRIMARY KEY,
  sha256 text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
SQL
for migration in /migrations/*.sql; do
  name="$(basename "$migration")"
  checksum="$(sha256sum "$migration" | cut -d ' ' -f 1)"
  previous="$(psql -XAt -v ON_ERROR_STOP=1 -c "SELECT sha256 FROM plan_video_deploy.migrations WHERE name = '$name'")"
  if [[ -n $previous ]]; then
    [[ $previous == "$checksum" ]] || {
      echo "Changed applied migration: $name" >&2
      exit 1
    }
    continue
  fi
  psql -X -v ON_ERROR_STOP=1 --single-transaction -f "$migration" \
    -c "INSERT INTO plan_video_deploy.migrations (name, sha256) VALUES ('$name', '$checksum')"
done
psql -X -v ON_ERROR_STOP=1 <<'SQL'
DELETE FROM public.waitlist WHERE email = 'reviewer@plan.video';
UPDATE public.invite_gate SET invite_only = true;
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('plan-video', 'plan-video', false, 524288000)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 524288000;
NOTIFY pgrst, 'reload schema';
SQL
