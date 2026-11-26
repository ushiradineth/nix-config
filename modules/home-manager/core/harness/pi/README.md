# Pi

This Home Manager module installs the pinned Pi package. Core modules are discovered automatically;
no additional import is needed. Build with `just build-dry`, then apply with the usual authorized
system-switch workflow.

## Auto routing

Set the startup default in Home Manager with `programs.jiyu-pi.defaultModel = "jiyu/auto";`. Home
Manager applies this default on activation, including to an existing `~/.pi/agent/settings.json`,
and leaves other preferences and credentials alone. Pi can still save a different selection until
the next activation. Resuming a session can restore that session's model; use `/model` to switch it.

`jiyu` names the router, not a provider you sign in to. For GPT routes, use **Sign in with ChatGPT**
in `/login` (the `openai` provider, not legacy OpenAI Codex). Tokens stay in Pi's private
`auth.json`.

| Task                                                     | Auto preference                           |
| -------------------------------------------------------- | ----------------------------------------- |
| Coding, debugging, and general work                      | GPT-6.2 Sol → GPT-6.1 Sol → GPT-6.1 Terra |
| `explore` or discovery, e.g. “Where is this loaded?”     | GPT-6 Luna                                |
| Reviews, audits, plan critiques, and the `reviewer` role | Claude Code Opus (read-only)              |
| Planning and design in `jiyu` or `sudo-jiyu`             | Astra drafts; Opus critiques              |
| Escalation in `jiyu` or `sudo-jiyu`                      | GPT-6.2 Astra → GPT-6 Astra               |

[`core/shared/models.json`](../../shared/models.json) defines the preferred model order and also
feeds OpenCode and Lazygit. If Pi only lists the older Sol or Astra, run `pi update --models` and
restart Pi to refresh the catalog. Auto skips models missing from the local catalog or lacking
configured credentials; it doesn't buy access or change providers when a request fails.

Auto uses the role or the first request it recognizes in a user turn, even after a sentence of
context. It doesn't make a separate classifier call. For example, ask “Audit this module for
regressions” for Opus, then “Implement the fixes” for Sol. A physical model pin overrides Auto for
your own turns. Auto keeps a compatible OpenAI model and thinking level through tool follow-ups and
retries. The footer shows which model actually replied after `auto →`.

Ask “Plan the migration” to have Astra investigate read-only and draft a plan. Pi sends only the
completed plan text to Opus, with no file tools, conversation, or Git diff. Pi shows the plan and
the critique together, then stops. Ask to implement in a separate turn after you've reviewed both.
Clarifying questions, ordinary escalations, and pinned model turns don't trigger an automatic
critique. If Opus can't review, Pi keeps the plan and shows the error.

Direct Auto reviews and `subagent` assignments to `reviewer` use the same native Claude Code Opus
reviewer. Delegation uses Opus even when the caller pins a different model. Pi uses
`claude auth login`, not Pi's Anthropic login or an API key. Claude gets the assignment, not the
conversation. Name a local file or paste the relevant text when critiquing a plan; use a local file
path instead of a Pi image attachment. An explicit whole-tree request such as “Review the working
tree” or “Review my changes” adds bounded Git diffs and untracked paths in the current directory.
For a delegated reviewer, use `includeWorkingTree` to send those diffs. Don't send diffs that
contain secrets.

Claude has Read, Grep and Glob, but no shell, edit, delegation or MCP tools. Claude Code controls
its own billing and effort. If Opus isn't available, Pi reports the error rather than having OpenAI
review its own work. Non-review Auto turns never fall back to Opus.

## Shared configuration

[`core/shared`](../../shared) owns role prompts, command templates, guidance, skills, the Obsidian
implementation, assistant connectors and the role policy. OpenCode merges that policy into its local
configuration; Pi translates the same ordered permission rules and tool names. Shared skills are
available as `/skill:name`.

| Role      | Select or dispatch                         | Access                                      |
| --------- | ------------------------------------------ | ------------------------------------------- |
| jiyu      | Default; `/agent jiyu`                     | Coding, verification and bounded delegation |
| sudo-jiyu | `/agent sudo-jiyu` with confirmation       | Every tool action allowed                   |
| assistant | `/assistant`, `/agent assistant`, subagent | Personal services and Obsidian; no shell    |
| general   | `subagent` or `pi --agent general`         | Bounded implementation; no delegation       |
| explore   | `subagent` or `pi --agent explore`         | Read-only source investigation              |
| reviewer  | `subagent` or `pi --agent reviewer`        | Read-only review                            |

`pi --agent <name>` explicitly selects a role at startup. A session remembers role switches on its
current branch. All workers, including an assistant dispatched as a worker, are leaves. Pi workers
inherit the parent's selection and thinking level; Auto then routes using their role. Shared slash
commands honor their `agent` frontmatter; ordinary skill commands keep the current role. OpenCode's
disabled plan/build roles and its title generation model do not have a separate Pi role.

The assistant registers the same Actual Budget, documents and Gmail MCP servers, with the same Gmail
tool allowlist, scope and callback URL. Existing `opencode-assistant setup` credentials are reused
by the local connectors. In an interactive assistant session, use `/mcp` to inspect services and
`/mcp login google` for Pi's separate OAuth login. Extension-registered servers are not loaded by
the standalone `pi mcp` shell commands. No connection or account access is implied by registration.

## Permission differences

Use `/permissions auto` to approve `ask` actions for the current interactive session, or
`/permissions prompt` to ask again. `/permissions` opens the selector. Auto keeps explicit denials
and the `sudo-jiyu` confirmation in place. New, resumed, and reloaded sessions start in prompt mode;
workers don't inherit auto-approval.

When Pi runs interactively in tmux, automatically named windows show `pi` instead of `node`. Exiting
Pi restores normal naming, and manually named windows keep their names.

Pi has no built-in OpenCode agent or permission configuration, so the managed extension checks tool
calls, including nested calls from codemode. It maps `bash` to shell, `find` to glob, `ls` to list,
and both write/edit to edit. It checks file-tool paths after resolving symlinks. Compound shell
commands check each literal command; expansions and interpreter wrappers additionally require
approval. A prompt cannot be approved in a headless worker, so it is blocked there.

Explore and reviewer also lose shell access: Pi's shell cannot enforce read-only filesystem access.
The same restriction applies to `!`/`!!` shell shortcuts. These are tool approval rules, not an OS
sandbox; the operator can disable extensions, and trusted executable code has process privileges.
Only use trusted project extensions and grant Pi project trust deliberately.

Pi uses its native Code Mode. Interactive sessions inside tmux send completion, error, and extension
permission/question events to the shared attention inbox (`Prefix+i`). WakaTime heartbeats use
`~/.wakatime.cfg` for project-level Wakapi reporting; prompt text is not logged by the hook. With
tmux extended keys enabled, Shift+Enter inserts a new line and Enter submits. `Ctrl+J` is also a
newline shortcut.

OpenCode plugins and context-mode are not copied. Pi uses native compaction and bounded reads;
checklists remain in conversation. Web search/fetch is not a built-in Pi tool here. Skills that need
a browser use the existing browser tooling when available.

The runtime check uses a local fake model and temporary credentials. It covers permission ordering,
read-only workers, assistant isolation, shell approvals, symlink paths, extension loading and
cross-provider model selection, without real model or service requests.
