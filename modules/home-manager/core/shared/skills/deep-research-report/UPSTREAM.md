# Provenance

This is a local implementation of the workflow in Claude's synced `deep-research` skill. The synced
bundle is not included: no redistribution license was found for it. Anthropic describes the
underlying approach in [How we built our multi-agent research system][article].

The catalog uses a distinct name so it can coexist with the synced skill. It retains the
coordinator, parallel evidence gathering, optional follow-up, and report synthesis, but does not
depend on Claude-specific tools. It also supports direct research when delegation is unavailable and
can deliver entirely in chat when requested.

[article]: https://www.anthropic.com/engineering/multi-agent-research-system
