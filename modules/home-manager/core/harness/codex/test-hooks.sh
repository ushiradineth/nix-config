#!/usr/bin/env bash
set -euo pipefail

# The features subcommand cannot select a profile.
profile="$CODEX_HOME/jiyu.config.toml"
export CODEX_HOME="$TMPDIR/hooks-codex"
mkdir -p "$CODEX_HOME" ./stubs
cp "$profile" "$CODEX_HOME/config.toml"
codex features list | grep -E '^code_mode +under development +true$'

remarshal -if toml -of json <"$profile" | jq -e '
  [.hooks | del(.state) | to_entries[] | .key as $event | .value[]
    | .matcher as $matcher | .hooks[] | . + {eventName: $event, matcher: $matcher}]
' >hooks.json
jq -e '
  length == 8
  and ([.[] | select(.matcher == "^request_user_input$") | .eventName] | sort) == ["PostToolUse", "PreToolUse"]
  and ([.[] | select(.async) | .eventName] | sort) == ["Stop", "UserPromptSubmit"]
' hooks.json

cat >stubs/ai-attention <<'EOF'
#!/bin/sh
jq -c --arg runtime "$1" --arg action "$2" '[$runtime, $action, .]' >> "$ATTENTION_CALLS"
echo 'unexpected stdout from ai-attention'
exit 1
EOF
chmod +x stubs/ai-attention
export PATH="$PWD/stubs:$PATH" ATTENTION_CALLS="$PWD/attention.jsonl" WAKATIME_CALLS="$PWD/wakatime.txt"

run_hook() {
  local command
  command=$(jq -er --arg name "$1" --arg mode "$2" '.[] | select(.eventName == $name and (.command | contains($mode))) | .command' hooks.json)
  bash -c "$command" >stdout
  test ! -s stdout
}

run_hook UserPromptSubmit 'attention start' <<'EOF'
{"hook_event_name":"UserPromptSubmit","session_id":"S","turn_id":"T","cwd":"/project space","prompt":"private"}
EOF
run_hook Stop 'attention complete' <<'EOF'
{"hook_event_name":"Stop","session_id":"S","turn_id":"T","cwd":"/project space","stop_hook_active":false,"last_assistant_message":"private"}
EOF
run_hook PreToolUse 'attention question' <<'EOF'
{"hook_event_name":"PreToolUse","session_id":"S","turn_id":"T","cwd":"/project space","tool_name":"request_user_input","tool_use_id":"Q","tool_input":{"questions":["private"]}}
EOF
run_hook PostToolUse 'attention resolved' <<'EOF'
{"hook_event_name":"PostToolUse","session_id":"S","turn_id":"T","cwd":"/project space","tool_name":"request_user_input","tool_use_id":"Q","tool_response":"private"}
EOF
run_hook Interrupt 'attention resolved' <<'EOF'
{"hook_event_name":"Interrupt","session_id":"S","turn_id":"T","cwd":"/project space"}
EOF
run_hook SessionEnd 'attention resolved' <<'EOF'
{"hook_event_name":"SessionEnd","session_id":"S","cwd":"/project space","reason":"shutdown"}
EOF
run_hook UserPromptSubmit 'attention start' <<'EOF'
{"hook_event_name":"UserPromptSubmit","session_id":"S","turn_id":"T","cwd":"/project space","agent_id":"child"}
EOF
run_hook UserPromptSubmit 'attention start' <<<"malformed"
jq -se '
  . == (
    {session_id:"S", turn_id:"T", cwd:"/project space"} as $common
    | {tool_name:"request_user_input", tool_use_id:"Q"} as $tool
    | [
        ["codex", "start", ($common + {hook_event_name:"UserPromptSubmit"})],
        ["codex", "complete", ($common + {hook_event_name:"Stop"})],
        ["codex", "question", ($common + $tool + {hook_event_name:"PreToolUse"})],
        ["codex", "resolved", ($common + $tool + {hook_event_name:"PostToolUse"})],
        ["codex", "resolved", ($common + {hook_event_name:"Interrupt"})],
        ["codex", "resolved", ($common + {hook_event_name:"SessionEnd"} | del(.turn_id))]
      ]
  )
' "$ATTENTION_CALLS"

run_hook UserPromptSubmit wakapi <<<'{"cwd":"/project space"}'
test ! -e "$WAKATIME_CALLS"
touch "$HOME/.wakatime.cfg"
run_hook UserPromptSubmit wakapi <<<'{"cwd":"/project space","agent_type":"child"}'
run_hook Stop wakapi <<<'{"cwd":"/project space","stop_hook_active":true}'
test ! -e "$WAKATIME_CALLS"
run_hook UserPromptSubmit wakapi <<<'{"cwd":"/project space","prompt":"private"}'
printf '%s\n' --config "$HOME/.wakatime.cfg" --entity Codex --entity-type app \
  --project-folder '/project space' --category 'ai coding' --plugin codex-jiyu/1 >expected-wakatime
diff -u expected-wakatime "$WAKATIME_CALLS"
