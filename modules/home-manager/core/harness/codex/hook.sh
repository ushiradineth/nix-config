# shellcheck shell=bash
case "$1" in
attention)
  command -v ai-attention >/dev/null || exit 0
  event=$(jq -ec '
      select(.agent_id == null and .agent_type == null and .stop_hook_active != true)
      | def nonempty: type == "string" and length > 0;
        select(all(.session_id, .cwd, .hook_event_name; nonempty))
      | if .hook_event_name == "SessionEnd" then {session_id, cwd, hook_event_name}
        elif (.turn_id | nonempty) then
          {session_id, turn_id, cwd, hook_event_name}
          + (if .tool_name == "request_user_input" then
               select(.tool_use_id | nonempty) | {tool_name, tool_use_id}
             else {} end)
        else empty end
    ' 2>/dev/null) || exit 0
  ai-attention codex "$2" <<<"$event" >/dev/null 2>&1 || :
  ;;
wakapi)
  [[ -n ${HOME:-} && -f "$HOME/.wakatime.cfg" ]] || exit 0
  cwd=$(jq -er '
      select(.agent_id == null and .agent_type == null and .stop_hook_active != true)
      | .cwd | select(type == "string" and startswith("/"))
    ' 2>/dev/null) || exit 0
  wakatime-cli --config "$HOME/.wakatime.cfg" --entity Codex --entity-type app \
    --project-folder "$cwd" --category 'ai coding' --plugin codex-jiyu/1 \
    >/dev/null 2>&1 || :
  ;;
esac
