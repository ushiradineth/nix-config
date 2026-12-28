You are answering one planning question for the project "{{project}}". Your current folder is a git worktree with its code.

# {{id}}: {{title}}

{{spec}}

# Rules

- Change no project files. Your report is the whole result.
- Don't start other agents or subagents.
- Check claims against the code, documentation or a quick experiment. Mark what you couldn't verify.
- Recommend one approach. Break it into tasks one agent can finish, with the files each owns, their order, and how to prove each works.

When you are finished:

1. Write {{report}} in this folder.
2. Run: hc send {{manager}} "{{id}} ready"
3. Stop.
