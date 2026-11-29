# Agent Reach upstream

- Repository: <https://github.com/Panniantong/Agent-Reach>
- Reviewed version: `v1.6.1` (`7a38047acf26a729cbb27851e3cb81639da86b29`)
- Source:
  [upstream skill](https://github.com/Panniantong/Agent-Reach/blob/v1.6.1/agent_reach/skill/SKILL_en.md)
- License: [MIT](https://github.com/Panniantong/Agent-Reach/blob/v1.6.1/LICENSE)

This local skill keeps the upstream read-only workflow. Home Manager owns skill discovery; the
upstream installer, skill linking, updates, and browser session import are not part of the harness.

Home Manager installs the pinned CLI from the GitHub release. Use `agent-reach doctor --text` to see
which channels are ready. Set up additional channels individually when needed; upstream
`agent-reach setup` also installs a copy of the skill, so don't run it on this harness. Update the
CLI through Nix, not `agent-reach update`.
