# Codex with Jiyu

Run `codex` to start the managed Jiyu workflow. This is also the default for `codex resume` and
`codex fork`. The profile layers the shared Jiyu guidance onto your existing configuration without
setting a model or effort. It doesn't replace `~/.codex/config.toml`, `~/.codex/AGENTS.md`, or your
login and sessions.

The default Jiyu launch runs in embedded mode because Codex profiles require it. For an explicit
launch, use `codex --no-daemon -p jiyu`. Code Mode is still experimental; the Jiyu profile hides its
startup reminder.

Shared skills appear in Codex's native skill picker and work with `$skill-name` (for example,
`$jiyu-mode`). They are linked individually under `~/.agents/skills` alongside existing skills.
Codex loads the workers from `~/.codex/agents`:

| Role                   | Codex agent     |
| ---------------------- | --------------- |
| Bounded implementation | `jiyu-general`  |
| Exploration            | `jiyu-explore`  |
| Review                 | `jiyu-reviewer` |

The profile uses native Code Mode and the existing Codex sandbox and approvals. The exploration and
review roles are instructed to stay read-only; they don't get a separate sandbox. OpenCode slash
commands, the Pi permission toggle, and OpenCode plugins are not portable to Codex. Use the managed
`assistant` in Pi or OpenCode for Actual Budget, Gmail, tax documents, and Obsidian.

Use `codex -p default` to skip Jiyu (this uses the base configuration unless you have a
`default.config.toml`), or `-p <name>` for another profile. `codex exec`, login, app-server, and
other administrative commands keep their native defaults. No model routing is installed.

In tmux, the `jiyu` profile sends completion and supported question events to the shared AI
attention inbox (`Prefix+i`). Trust the generated hooks in Codex first. It also logs project-level
Wakapi activity through `wakatime-cli` using `~/.wakatime.cfg`. The hooks do not send prompt text.
Home Manager updates the managed settings in `~/.codex/jiyu.config.toml` and leaves Codex's hook
trust state intact. Review changed hooks in Codex when prompted.
