# Codex runtime

Use Codex's native skills and agent tools. To load a skill, read its `SKILL.md` from the skill
inventory. The user can invoke it with `$skill-name`. For substantive work, load `jiyu-mode` and
follow one playbook. Use a native plan when a playbook calls for a checklist. If a required question
tool is unavailable in the current mode, ask the user directly.

Map shared worker roles to Codex custom agents: `general` → `jiyu-general`, `explore` →
`jiyu-explore`, `reviewer` → `jiyu-reviewer`. Give workers a bounded task and wait for their results
using Codex's native tools. Do not assume different models are in use. Use Codex's native sandbox
and approval flow, not commands or permissions described for OpenCode or Pi.

The personal service tools and Obsidian adapter are not installed in this profile. For work
requiring those services, direct the user to the managed Pi or OpenCode `assistant` role rather than
trying to recreate their permissions with shell commands.
