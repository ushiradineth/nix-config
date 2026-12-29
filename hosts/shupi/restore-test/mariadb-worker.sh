#!/usr/bin/env bash
set -euo pipefail
export HOME="$PWD"
mariadb-install-db --datadir="$PWD/cluster" --auth-root-authentication-method=normal --skip-test-db >init.log 2>&1
mariadbd --datadir="$PWD/cluster" --socket="$PWD/db.sock" --pid-file="$PWD/db.pid" --skip-networking --innodb-buffer-pool-size=128M --log-error="$PWD/server.log" &
pid=$!
trap 'kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
ready=0
for ((i = 0; i < 120; i++)); do
  if mariadb-admin --no-defaults --socket="$PWD/db.sock" -uroot ping >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[ "$ready" = 1 ]
# Keep the authenticated connection: the all-databases dump restores root credentials.
{
  cat input
  printf '\n'
  cat <<'SQL'
SET SESSION group_concat_max_len=1048576;
SELECT COUNT(*), GROUP_CONCAT(CONCAT('SELECT COUNT(*) AS n FROM ', CHAR(96), REPLACE(TABLE_SCHEMA, CHAR(96), REPEAT(CHAR(96),2)), CHAR(96), '.', CHAR(96), REPLACE(TABLE_NAME, CHAR(96), REPEAT(CHAR(96),2)), CHAR(96)) SEPARATOR ' UNION ALL ')
INTO @table_count, @table_queries FROM information_schema.TABLES
WHERE TABLE_TYPE='BASE TABLE' AND TABLE_SCHEMA NOT IN ('mysql','sys','performance_schema','information_schema');
SET @count_query=IF(@table_count > 0 AND LENGTH(@table_queries) < @@group_concat_max_len,
  CONCAT('SELECT ', @table_count, ',COALESCE(SUM(n),0) FROM (', @table_queries, ') AS restore_counts'), NULL);
PREPARE restore_count_statement FROM @count_query;
EXECUTE restore_count_statement;
DEALLOCATE PREPARE restore_count_statement;
SQL
} | mariadb --no-defaults --socket="$PWD/db.sock" -uroot -N -B >counts 2>import.log
awk 'NF != 2 || $1 !~ /^[0-9]+$/ || $2 !~ /^[0-9]+$/ {exit 1}
     {tables=$1; rows=$2; records++}
     END {if (records != 1 || !tables || !rows) exit 1; printf "%d %d\n", tables, rows}' counts >result
