# Herdr

- `home/` is `~/.config/herdr-app`: the `herdr-factory` layout, its `factory-*` mods, theme, keys
  and settings. Edits show in the app at once, without a rebuild. Herdr writes its own files here
  too; `home/.gitignore` keeps them out of git.
- `factory/` is the `factory` command, its roles (`config.json`) and its prompts.

After changing a mod, run `herdr-app check ~/.config/herdr-app/mods/<mod>`. `where.js` is copied
into seven mods, because a mod can't import another's files: change every copy together.

The layout started as [realtonypark/herdr-factory](https://github.com/realtonypark/herdr-factory)
(MIT, see `licenses/`).
