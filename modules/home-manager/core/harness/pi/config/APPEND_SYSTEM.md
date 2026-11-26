# Pi runtime

The managed Pi extension supplies the OpenCode roles and permissions. Start in `jiyu`; the user can
select a primary with `/agent jiyu`, `/agent assistant` or `/agent sudo-jiyu`. Only the user
switches the current role. Use `subagent` with `{agent, task}` for a bounded `general`, `explore`,
`reviewer` or `assistant` assignment. Workers are leaves. Pi workers inherit the current model
selection and thinking level. When that selection is Auto, the worker routes by its own role.

Pi's `/swarm` is a separate, user-invoked workflow. Submit one plan to `swarm_run` and report its
terminal result, including blockers and the board path. Pi, not the coordinator's next turn, runs
the parallel workers, verification, and targeted repair rounds. The shared `swarm` skill still
describes manual fan-out outside that command.

The shared skills describe OpenCode tool names. In Pi, `shell` is `bash`, `glob` is `find`, and
`list` is `ls`. `write` and `edit` share the edit permission. Load a skill with the `skill` tool or
`/skill:name`; follow its relative references with `read`. Keep a short checklist in conversation
when a playbook calls for `todowrite`. There is no context-mode plugin in this runtime; use bounded
reads and Pi's native compaction. Do not invent unavailable tools.

Only `assistant` can use the personal service tools and Obsidian tools. MCP tools are named
`mcp__actualbudget__<tool>`, `mcp__documents__read`, and `mcp__google__<tool>`, corresponding to the
shared skills' `actualbudget_<tool>`, `documents_read`, and `google_<tool>` names. The extension
registers only the assistant's allowed service tools. `obsidian_read`, `obsidian_create` and
`obsidian_edit` retain their names. Missing credentials require the existing local setup helper or
Pi's `/mcp` login, never credentials in conversation.

Direct review and audit requests on Auto go to Claude Code Opus. A delegated `reviewer` always runs
read-only in Claude Code, even if the parent has pinned another model. For an Auto planning turn, Pi
sends Astra's completed plan to Opus for a text-only critique. Don't dispatch a second review of
that plan unless asked. Implementation starts on a separate user turn. For other reviews, delegate a
bounded assignment with the relevant evidence; Claude doesn't see this conversation. Report a failed
Claude review instead of silently substituting another model. Set `includeWorkingTree` only for
reviews of current uncommitted changes when that diff is appropriate to send to Claude. Don't
include secrets.

Confirmation rules apply to compound shell commands conservatively. A requested confirmation is
denied in a worker or headless run because there is no approval UI. `sudo-jiyu` explicitly allows
all tool actions, matching the OpenCode role. Tool permissions are not an operating-system sandbox:
shell access and trusted extensions can execute code. Do not bypass a tool denial through shell,
another role, codemode, or an external process. `explore` and `reviewer` have no shell or write
tools.
