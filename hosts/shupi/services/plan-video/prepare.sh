#!/usr/bin/env bash
set -euo pipefail
umask 0077
state="${PLAN_VIDEO_STATE:-/srv/plan-video}"
install -d -m 0700 "$state" "$state/config" "$state/db-config"

if [[ ! -e "$state/credentials.env" ]]; then
  if [[ -d "$state/postgres" || -d "$state/files" ]]; then
    echo 'Refusing to generate new keys over existing Plan Video data; restore credentials.env from backup.' >&2
    exit 1
  fi
  tmp="$(mktemp "$state/credentials.env.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  jwt_secret="$(openssl rand -hex 32)"
  jwt() {
    local role="$1" payload signature
    payload="$(printf '{"role":"%s","iss":"supabase","iat":%s,"exp":%s}' "$role" "$(date +%s)" "$(($(date +%s) + 10 * 365 * 86400))" | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
    signature="$(printf '%s.%s' 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9' "$payload" | JWT_SIGNING_KEY="$jwt_secret" openssl dgst -sha256 -hmac-env JWT_SIGNING_KEY -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
    printf '%s.%s.%s' 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9' "$payload" "$signature"
  }
  {
    printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)"
    printf 'JWT_SECRET=%s\n' "$jwt_secret"
    printf 'ANON_KEY=%s\n' "$(jwt anon)"
    printf 'SERVICE_ROLE_KEY=%s\n' "$(jwt service_role)"
    printf 'SECRET_KEY_BASE=%s\n' "$(openssl rand -hex 64)"
    printf 'REALTIME_DB_ENC_KEY=%s\n' "$(openssl rand -hex 8)"
    printf 'S3_ACCESS_KEY=%s\n' "$(openssl rand -hex 10)"
    printf 'S3_SECRET_KEY=%s\n' "$(openssl rand -hex 32)"
    printf 'TOKEN_KEY=%s\n' "$(openssl rand -base64 32)"
    printf 'SENDER_SECRET=%s\n' "$(openssl rand -hex 32)"
    printf 'SEND_FROM=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$tmp"
  mv "$tmp" "$state/credentials.env"
  trap - EXIT
fi

# Only this generated file is shell syntax; other settings are read by Compose, never sourced.
# shellcheck source=/dev/null
source "$state/credentials.env"
: "${POSTGRES_PASSWORD:?}" "${JWT_SECRET:?}" "${ANON_KEY:?}" "${SERVICE_ROLE_KEY:?}"
: "${S3_ACCESS_KEY:?}" "${S3_SECRET_KEY:?}" "${TOKEN_KEY:?}" "${SENDER_SECRET:?}" "${SEND_FROM:?}"

cat >"$state/config/r2.env" <<EOF
SUPABASE_URL=http://127.0.0.1:48032
SUPABASE_ANON_KEY=$ANON_KEY
R2_ACCOUNT_ID=local
R2_ENDPOINT=https://pv-bucket.shupi.ushira.com/s3
R2_ACCESS_KEY_ID=$S3_ACCESS_KEY
R2_SECRET_ACCESS_KEY=$S3_SECRET_KEY
R2_BUCKET=plan-video
PUBLIC_URL=https://pv.shupi.ushira.com
REQUIRE_INVITE=true
EOF
cat >"$state/config/publisher.env" <<EOF
SUPABASE_URL=http://127.0.0.1:48032
SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY
TOKEN_KEY=$TOKEN_KEY
SENDER_SECRET=$SENDER_SECRET
SEND_FROM=$SEND_FROM
PUBLIC_URL=https://pv.shupi.ushira.com
EOF
printf 'SENDER_SECRET=%s\n' "$SENDER_SECRET" >"$state/config/gateway.env"
for network in tiktok youtube linkedin x meta; do
  if [[ ! -e "$state/config/$network.env" ]]; then
    install -m 0600 /dev/null "$state/config/$network.env"
  fi
done
