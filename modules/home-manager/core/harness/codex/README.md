# Codex with Jiyu

Start `codex -p jiyu` for the managed workflow. This Home Manager module installs Codex from the
same pinned package source as before. The profile layers the shared Jiyu guidance onto your existing
configuration without setting a model or effort. It doesn't replace `~/.codex/config.toml`,
`~/.codex/AGENTS.md`, or your login and sessions.

Shared skills appear in Codex's native skill picker and work with `$skill-name` (for example,
`$jiyu-mode`). They are linked individually under `~/.agents/skills` alongside existing skills.
Codex loads the workers from `~/.codex/agents`:

| Role                   | Codex agent     |
| ---------------------- | --------------- |
| Bounded implementation | `jiyu-general`  |
| Read-only exploration  | `jiyu-explore`  |
| Read-only review       | `jiyu-reviewer` |

The profile caps delegation at one level and uses Codex's native sandbox and approvals. OpenCode
slash commands, the Pi permission toggle, and OpenCode plugins are not portable to Codex. Use the
managed `assistant` in Pi or OpenCode for Actual Budget, Gmail, tax documents, and Obsidian.

Plain `codex` still uses your ordinary profile, with the shared skills and worker definitions
available for explicit use. No model routing is installed.
