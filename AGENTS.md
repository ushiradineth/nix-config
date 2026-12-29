# AGENTS.md

## Commands

- Format: `just fmt`
- Current-system checks: `just check`
- Direct check command: `nix flake check --extra-experimental-features 'nix-command flakes'`
- macOS apply local host: `just build`
- macOS build only: `just build-dry`
- Linux apply local host: `just build`
- Linux build only: `just build-dry`
- Remote bootstrap: `just init <hostname>`
- Remote deploy via colmena tag: `just deploy <tag> [switch|boot|dry-activate]`
- Remote deploy dry-run: `just deploy-dry <tag>`

## Validation

- This repo has no tests. Do not add test files or test checks.
- `just check` runs the pre-commit hooks configured in `parts/development.nix`: `alejandra`,
  `prettier`, `deadnix`, `statix`, `typos`. It also evaluates the configuration.
- Run formatter before check when touching multiple files: `just fmt && just check`
- For host-specific changes, run a non-switching build first: `just build-dry`
- Agent skills, prompts and harness wiring live in `ushiradineth/agents`, consumed as the `agents`
  flake input. Build against a local checkout with `AGENTS_DIR=$HOME/Code/agents just build-dry`.
  After publishing changes, update the pin with `just upp agents`.
- TODO: no `.github/workflows` found. Confirm whether CI runs `just check` externally.

## Project Structure

- Root composition in `flake.nix` imports `outputs/*` and `parts/*`
- Host outputs:
  - `outputs/linux/` for `nixosConfigurations`
  - `outputs/darwin/` for `darwinConfigurations`
  - `outputs/colmena/` for remote deployment nodes
- Reusable modules:
  - `modules/nix-modules/{core,darwin,linux}` for system modules
  - `modules/home-manager/{core,darwin,linux}` for user-space modules
- Shared helpers and data: `lib/`, `vars/`, `overlays/`
- Herdr configuration lives in the
  [`herdr-config` checkout](https://github.com/ushiradineth/herdr-config).
- Dev templates for other repos: `flakes/`

## Code Style

- Nix formatting: enforced by `alejandra` via `just fmt`
- Markdown/YAML/JSON/CSS formatting: enforced by `prettier` with `.prettierrc.yaml`
- Shell formatting/linting in checks: `shfmt`, `shellcheck`
- Keep modules small and composable. Follow existing pattern of grouped attrs and `let ... in` where
  needed.
- Example (Nix attr formatting style):

```nix
{inputs, ...}: {
  imports = [
    ./core
    ./darwin
  ];
}
```

## Git Workflow

- Before edits: `git status --short && git diff && git diff --cached`
- Keep changes scoped. Do not include unrelated files in the same commit.
- Run `just fmt` for touched files, then `just check` before opening PR.
- Follow existing commit style from history: conventional-like prefixes (`feat:`, `fix:`,
  `refactor:`, `chore:`, `style:`)
- Do not amend or force-push unless explicitly requested.

## Boundaries

### Always

- Use commands from this file or verified repo docs only.
- Prefer dry-run/build-only flows (`just build-dry`, `just deploy-dry`) before apply/deploy.
- Keep secrets out of commits. This repo references private input `mysecrets` in `flake.nix`.
- Respect nearest-guide precedence when editing under nested `AGENTS.md` paths.
- Keep `CLAUDE.md` as a symlink to `AGENTS.md` so Claude-compatible agents read the same guide.
- Treat NixOS and Home Manager state versions as lifecycle contracts. Do not bump them during
  release upgrades.

### Ask first

- Running switching/apply commands that mutate the active system (`just build`,
  `nixos-rebuild switch`, `darwin-rebuild switch`)
- Remote bootstrap/deployment commands (`just init`, `just deploy`)
- Changing secret wiring or private flake inputs (`mysecrets`, agenix-related paths)
- Updating `flake.lock` or broad input upgrades (`just up`, `just upp <input>`) when not explicitly
  requested

### Never

- Commit credentials, keys, tokens, or decrypted secret material
- Bypass hooks with `--no-verify` or similar flags
- Use destructive git operations (`reset --hard`, force push) without explicit instruction

## Verification Checklist

- [ ] `just fmt`
- [ ] `just check`
- [ ] If host-specific: `just build-dry`
- [ ] If remote-specific: `just deploy-dry <tag>`
- [ ] `git status --short` shows only intended files
