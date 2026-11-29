FROM node:22.22.1-bookworm-slim@sha256:4f77a690f2f8946ab16fe1e791a3ac0667ae1c3575c3e4d0d4589e9ed5bfaf3d AS source
WORKDIR /app
COPY source/ ./
COPY local-s3.patch /tmp/local-s3.patch
RUN apt-get update && apt-get install -y --no-install-recommends patch git ca-certificates && rm -rf /var/lib/apt/lists/* \
    && patch -p1 < /tmp/local-s3.patch \
    && tar -czf /tmp/source.tar.gz .

FROM source AS services
RUN for service in publisher storage photos; do \
      (cd "services/$service" && npm ci --omit=dev --no-audit --no-fund) || exit; \
    done
WORKDIR /app/services
CMD ["node", "publisher/server.mjs"]

FROM source AS web-build
RUN npm ci --no-audit --no-fund
ARG ANON_KEY
ENV VITE_SUPABASE_URL=https://pv-db.shupi.ushira.com \
    VITE_APP_URL=https://pv.shupi.ushira.com \
    VITE_INVITE_ONLY=true
RUN test -n "$ANON_KEY" && VITE_SUPABASE_ANON_KEY="$ANON_KEY" npm run build

FROM nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236 AS web
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
COPY web.conf /etc/nginx/conf.d/default.conf
COPY --from=source /tmp/source.tar.gz /usr/share/nginx/html/source.tar.gz
