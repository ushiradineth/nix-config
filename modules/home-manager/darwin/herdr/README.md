# Herdr

- `home/` is `~/.config/herdr-app`: the `herdr-factory` layout, its `factory-*` mods, theme, keys
  and settings. Edits show in the app at once, without a rebuild. Herdr writes its own files here
  too; `home/.gitignore` keeps them out of git.
- `factory/` is the `factory` command, its roles (`config.json`) and its prompts.

After changing a mod, run `herdr-app check ~/.config/herdr-app/mods/<mod>`. `where.js` is copied
into seven mods, because a mod can't import another's files: change every copy together.

The layout started as [realtonypark/herdr-factory](https://github.com/realtonypark/herdr-factory)
(MIT, see `licenses/`).

## Usage limits

- New work stops at the lines in `factory/config.json` (`stopAt`): 80% of the 5-hour and 90% of the
  weekly limit. Reviews and rework stop at 100%. `--anyway` goes ahead.
- Claude's reading comes from the status line of every session factory starts. Each is recorded in
  `~/.local/state/factory-limits`, beside the state folder, because the `home/` mods watch that one
  recursively and would reload at each write.
- Codex's reading comes from its own session logs, so it is only as new as the last Codex run on
  this Mac.
- A reading at or past a line blocks until its window resets, however old. One below a line shows as
  unknown after 30 minutes and blocks nothing.
- A cut-off is read from the agent's own session log. A refused request leaves a rate-limit error
  there. An agent stopped mid-task leaves only the notice "Usage limit reached": if a Claude Code
  update rewords it, that agent looks finished again.

## Who is calling

`factory` also tells the caller by its parent processes. When that disagrees with `HC_TERMINAL_ID`,
or can't be told, one line goes to `log.jsonl` in `~/.local/state/factory-callers`: the last 1000,
command names only. It is log only: `wouldRefuse` changes nothing.
