# Pi runtime

The managed Pi extension supplies the OpenCode roles and permissions. Start in `jiyu`; the user can
select a primary with `/agent jiyu`, `/agent assistant` or `/agent sudo-jiyu`. Only the user
switches the current role. Use `subagent` with `{agent, task}` for a bounded `general`, `explore`,
`reviewer` or `assistant` assignment. Workers are leaves and inherit the current model selection and
thinking level. When that selection is Auto, the worker routes by its own role.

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

Auto reserves Claude for the read-only `reviewer` role. For an independent critique of a plan or
substantial change, delegate a bounded assignment to `reviewer`. Main-session planning and all
implementation stay on OpenAI under Auto. Do not assume a cross-model review: Auto can fall back to
OpenAI. Model selection does not change role permissions.

Confirmation rules apply to compound shell commands conservatively. A requested confirmation is
denied in a worker or headless run because there is no approval UI. `sudo-jiyu` explicitly allows
all tool actions, matching the OpenCode role. Tool permissions are not an operating-system sandbox:
shell access and trusted extensions can execute code. Do not bypass a tool denial through shell,
another role, codemode, or an external process. `explore` and `reviewer` have no shell or write
tools.
