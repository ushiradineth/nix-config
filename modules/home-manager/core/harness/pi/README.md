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

## Swarm

Open Pi in the repo and type `/swarm` for help. Start with one goal that has independent pieces. You
don't need to name the workers. Pi starts two to four and routes them by role: Luna for
investigation, Sol for edits, and Claude Code Opus for verification. Pi sends repair requests back
to the workers that own the affected files. The loop stops on verified completion, a blocker,
cancellation, four rounds, or 30 minutes.

```text
/swarm Investigate slow CLI startup. Cover extension loading and config discovery.
/swarm --write Add tests for the date and currency formatters --check npm test
/swarm --write Fix parser and renderer --worker-check "cargo test --lib" --check nix build --no-link
```

Plain `/swarm` is read-only. All workers can inspect Git status, diff, and log without a shell.
`--write` needs a clean Git checkout and your own `--check` command. Writers edit their assigned
files in separate worktrees and can run only the approved command there, not arbitrary shell.
Optionally put a quoted `--worker-check` before `--check` for a faster worker check. Use quotes
around the entire `--check` command or supply it directly. Keep checks repeatable and use e.g.
`--no-link` for Nix builds so they don't leave unrelated changes. Checks run local project code with
your permissions; use trusted commands and projects.

Pi stages candidate files in its disposable worktrees so Git-backed checks can see new files. It
runs the final check against the combined changes. If it passes, Opus approves, and the original
checkout is unchanged, Pi applies the patch there as unstaged edits. It never commits or pushes.

Use `/swarm-status` to see the current or latest saved run, even after restarting Pi in the same
directory. `/swarm-cancel` stops the active run without discarding work. Pi saves the board, worker
sessions, and any worktrees and patches under `~/.pi/agent/swarm` (or the configured Pi agent
directory). The board includes the approved check's exit status and bounded tails from both output
streams. A blocked run does not apply a patch or resume automatically. Use the integration worktree
reported by `/swarm-status` to inspect or continue the candidate. Remove worktrees with Git once you
no longer need them. OpenCode's `/swarm` still uses the shared skill.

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

The runtime check uses local fake models and temporary credentials. It covers permission ordering,
read-only workers, assistant isolation, shell approvals, symlink paths, extension loading,
cross-provider model selection, and the Swarm loop, patch integration, and cancellation without real
model or service requests.
