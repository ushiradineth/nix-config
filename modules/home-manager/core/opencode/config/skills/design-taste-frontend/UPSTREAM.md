# Upstream

- Repository: <https://github.com/Leonxlnx/taste-skill>
- Revision: `6c0b5c78f5d31776e2210305abaa210cdc0030bf`
- Version: tasteskill 2.5.1.
- Canonical source: `skills/taste-skill/`
- Skill tree: `90f92ba7a3ce514cf85a2809583712dbd14106ea`
- Skill Git blob: `7dc7a9fed097364515581a28ec45ef955620eede`
- License: MIT, copyright 2026 Leonxlnx; `LICENSE` copies the repository root license.
- License Git blob: `48a2f6640b81ff8eca9ce7f6a96337692713ef5b`

## Local differences

The complete skill tree preserves upstream bytes. Its directory is named `design-taste-frontend` to
match the skill's declared name. `LICENSE` and this provenance file are added locally. Prettier and
typos exclude the upstream files to preserve their bytes.

Home Manager copies the skill into the managed OpenCode configuration. No global installer or Claude
plugin hooks are activated. The Claude-specific `hooks` metadata remains upstream content; OpenCode
uses the explicit script instructions. The scripts require Node 22+ and a supported Chrome, Edge or
Chromium installation; ffmpeg is optional. Bundled photographs retain their source credits and
individual licenses in `assets/photos/photos.json` and `assets/layout/img/credits.json`.

## Updating

1. Inspect the complete skill tree and root license at an exact candidate revision.
2. Review changes against this pin, preserve the full tree, and update the identifiers above.
3. Verify the skill and license with `git hash-object`, confirm OpenCode discovery, and run
   `just fmt` and `just check` from the repository root.
4. Applying Home Manager and restarting OpenCode are separate operator actions.
