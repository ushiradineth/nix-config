#!/usr/bin/env bash
set -euo pipefail

latest=$1
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export TZ=UTC

printf 'fixture-password\n' >"$work/password"
printf 'wrong-password\n' >"$work/wrong"
repo=(-r "$work/repo" --password-file "$work/password")
restic "${repo[@]}" --quiet init

snapshot=$("$latest" "${repo[@]}")
test -z "$snapshot"
if "$latest" -r "$work/repo" --password-file "$work/wrong" >/dev/null 2>&1; then
  echo 'Expected an unreadable repo to fail, not report no snapshots' >&2
  exit 1
fi

mkdir -p "$work/code" "$work/archives"
printf 'code\n' >"$work/code/main.txt"
printf 'archive\n' >"$work/archives/archive.txt"
restic "${repo[@]}" --quiet backup --host shu --tag shu-code --time '2025-01-01 00:00:00' "$work/code"
restic "${repo[@]}" --quiet backup --host shu --tag shu-code --time '2025-01-02 00:00:00' "$work/code" "$work/archives"
restic "${repo[@]}" --quiet backup --host shu --tag unrelated --time '2025-01-03 00:00:00' "$work/code"

snapshot=$("$latest" "${repo[@]}")
if [ "$snapshot" != '1735776000' ]; then
  printf 'Expected the newest shu-code snapshot across path groups, got %s\n' "$snapshot" >&2
  exit 1
fi

for metadata in "$work/repo/snapshots/"*; do
  chmod u+w "$metadata"
  printf 'broken snapshot metadata\n' >"$metadata"
done
if "$latest" "${repo[@]}" >/dev/null 2>"$work/diagnostic"; then
  echo 'Expected unreadable snapshot metadata to fail, not report no snapshots' >&2
  exit 1
fi
test -s "$work/diagnostic"
