# Upstream

- Repository: <https://github.com/felipebasurto/unslop-ui>
- Revision: `bf709166f91cf46f254b8acbe8dc75d4c83efa66`
- Version: 1.0.1.
- Canonical source: `skills/unslop-ui/`
- Skill Git blob: `94df3c6e03b96a05ceb2093e95df66a054524766`
- References tree: `9a6826025b140dc0106c9da7f0f3d99c77b1a297`
- License: MIT, copyright 2026 Felipe Basurto; `LICENSE` copies the repository root license.
- License Git blob: `0f03880056657c57faf1d0b430f032cf99919571`

## Local differences

The complete skill tree preserves upstream bytes. `LICENSE` and this provenance file are added
locally. Prettier and typos exclude the upstream files to preserve their bytes. Home Manager copies
the skill into the managed OpenCode configuration without changing global agent configuration.

The upstream references retain attribution for adapted writing and alignment rules. The existing
`unslop` skill remains for general prose; `unslop-ui` handles interface copy and decoration.

## Updating

1. Inspect the complete skill tree and root license at an exact candidate revision.
2. Review changes against this pin, preserve the full tree, and update the identifiers above.
3. Verify the skill with `git hash-object`, confirm OpenCode discovery, and run `just fmt` and
   `just check` from the repository root.
4. Applying Home Manager and restarting OpenCode are separate operator actions.
