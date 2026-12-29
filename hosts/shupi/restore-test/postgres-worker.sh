#!/usr/bin/env bash
set -euo pipefail
export HOME="$PWD" PGHOST="$PWD/socket" PGUSER=postgres PGDATABASE=postgres
unset PGPORT PGSERVICE PGSERVICEFILE PGPASSFILE PGOPTIONS
mkdir socket
initdb --encoding=UTF8 -D cluster -U postgres --auth=trust --no-locale >init.log 2>&1
trap 'pg_ctl -D cluster -m immediate -w stop >stop.log 2>&1 || :' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
extra=""
if (($#)); then printf -v extra '%q ' "$@"; fi
pg_ctl -D cluster -l server.log -w start -o "-k $PGHOST -c listen_addresses='' -c shared_buffers=64MB $extra" >start.log 2>&1
case "$DUMP_KIND" in
all)
  # pg_dumpall always creates its source superuser. Only this exact duplicate
  # statement is removed; ON_ERROR_STOP remains set for every other statement.
  # Immich's restore needs this search_path for its earthdistance index.
  awk -v dump_name="${DUMP_NAME:-}" '
      /^COPY .* FROM stdin;$/ {copy=1}
      !copy && $0 == "CREATE ROLE postgres;" {next}
      !copy && dump_name == "immich.sql" && $0 == "SELECT pg_catalog.set_config(\047search_path\047, \047\047, false);" {
        print "SELECT pg_catalog.set_config(\047search_path\047, \047public, pg_catalog\047, true);"
        next
      }
      {print}
      $0 == "\\." {copy=0}
    ' input >filtered.sql
  psql -X -v ON_ERROR_STOP=1 -f filtered.sql >import.log 2>&1
  ;;
plain | custom)
  psql -X -v ON_ERROR_STOP=1 -c "CREATE ROLE $DUMP_ROLE;" >role.log 2>&1
  createdb restore_test
  if [ "$DUMP_KIND" = custom ]; then
    pg_restore --exit-on-error --no-owner --no-privileges -d restore_test input >import.log 2>&1
  else
    psql -X -v ON_ERROR_STOP=1 -d restore_test -f input >import.log 2>&1
  fi
  ;;
esac
psql -XAt -v ON_ERROR_STOP=1 -c "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname" >databases
: >counts
while IFS= read -r database; do
  psql -XAt -v ON_ERROR_STOP=1 --dbname="$database" <<'SQL' >>counts
SELECT format('SELECT count(*) FROM %I.%I;', schemaname, tablename)
FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
\gexec
SQL
done <databases
awk '/^[0-9]+$/ {tables++; rows += $1} END {printf "%d %d\n", tables, rows; if (!tables || !rows) exit 1}' counts >result
