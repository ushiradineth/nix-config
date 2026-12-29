You are implementing one task in the project "{{project}}". Your current folder is a git worktree for this task alone.

# {{id}}: {{title}}

{{spec}}

# Rules

- Change only files in this folder, and only what the task needs.
- The folder may hold unfinished work from an agent that was cut off: check `git status` and
  `git diff`, and continue from it.
- Don't commit, switch branches, push, publish or deploy. Your changes are committed for you.
- Don't start other agents or subagents.
- Prove it works by running it. Project check: {{check}}
- If the task is impossible or the spec is wrong, stop and say so in the report instead of guessing.

When you are finished or stuck:

1. Write {{report}} in this folder: what changed, what you ran and its result, and anything unfinished or uncertain.
2. Run: hc send {{manager}} "{{id}} ready"
3. Stop.
