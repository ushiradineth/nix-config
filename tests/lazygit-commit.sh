#!/usr/bin/env bash
set -euo pipefail

export HOME="$TMPDIR/home"
mkdir -p "$HOME" bin repo
export FIXTURE="$PWD" PATH="$PWD/bin:$PATH"
export GIT_CONFIG_NOSYSTEM=1 GIT_EDITOR="$PWD/bin/editor"
cat >bin/opencode <<'EOF'
#!/bin/sh
set -eu
test "$1 $2 $3" = 'run --agent commit-message'
cat > "$FIXTURE/diff"
echo '> commit-message · fixture' >&2
printf '%s\n' "$*" >> "$FIXTURE/calls"
if [ "${FAIL_MODEL:-}" = 1 ]; then
  echo 'fixture provider failure' >&2
  exit 3
elif [ "${BAD_DRAFTS:-}" = 1 ]; then
  printf '%s\n' 'fix(codex): preserve hook trust' 'Extra prose'
elif [ -n "${FIXTURE_SUBJECT:-}" ]; then
  printf '%s\n' "$FIXTURE_SUBJECT"
elif [ "$(wc -l < "$FIXTURE/calls")" -eq 1 ]; then
  echo 'Preserve Codex hook trust during profile updates'
else
  echo 'feat(pi): route reviews and critique plans with Opus'
fi
EOF
cat >bin/editor <<'EOF'
#!/bin/sh
head -n 1 "$1" > "$FIXTURE/draft"
EOF
chmod +x bin/opencode bin/editor

cd repo
git init -q
git config user.name Fixture
git config user.email fixture@example.invalid
if "$COMMIT_COMMAND" 2>error; then exit 1; fi
grep -F 'Stage changes' error
test ! -e "$FIXTURE/calls"

printf 'staged fixture\n' >file.txt
git add file.txt
printf 'unstaged fixture\n' >file.txt
if BAD_DRAFTS=1 "$COMMIT_COMMAND" 2>error; then exit 1; fi
grep -F 'expected a single type(scope): summary line' error
test "$(wc -l <"$FIXTURE/calls")" -eq 2
test ! -e "$FIXTURE/draft"

if FAIL_MODEL=1 "$COMMIT_COMMAND" 2>error; then exit 1; fi
grep -F 'fixture provider failure' error
test ! -e "$FIXTURE/draft"

: >"$FIXTURE/calls"
"$COMMIT_COMMAND" 2>error
test "$(wc -l <"$FIXTURE/calls")" -eq 2
grep -F 'previous answer was rejected: expected a single type(scope): summary line' "$FIXTURE/calls"
if grep -F '> commit-message' error; then exit 1; fi
grep -Fx 'feat(pi): route reviews and critique plans with Opus' "$FIXTURE/draft"
test "$(git log -1 --format=%s)" = 'feat(pi): route reviews and critique plans with Opus'
grep -Fx '+staged fixture' "$FIXTURE/diff"
if grep -F 'unstaged fixture' "$FIXTURE/diff"; then exit 1; fi
test "$(git show HEAD:file.txt)" = 'staged fixture'

printf 'next staged fixture\n' >file.txt
git add file.txt
boundary='feat(pi): hand Astra plans to Opus and keep the critique with the answer'
test "${#boundary}" -eq 72
rm "$FIXTURE/draft"
: >"$FIXTURE/calls"
if FIXTURE_SUBJECT="$boundary!" "$COMMIT_COMMAND" 2>error; then exit 1; fi
grep -F 'subject has 73 characters; maximum is 72' error
grep -F 'previous answer was rejected: subject has 73 characters; maximum is 72' "$FIXTURE/calls"
test "$(wc -l <"$FIXTURE/calls")" -eq 2
test ! -e "$FIXTURE/draft"

: >"$FIXTURE/calls"
FIXTURE_SUBJECT="$boundary" "$COMMIT_COMMAND" 2>error
test "$(wc -l <"$FIXTURE/calls")" -eq 1
grep -Fx "$boundary" "$FIXTURE/draft"
test "$(git log -1 --format=%s)" = "$boundary"
