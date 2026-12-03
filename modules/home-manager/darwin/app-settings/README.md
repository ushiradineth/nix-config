# Tinycast and Vorssaint settings

On apply, Home Manager copies these snapshots into `$XDG_CONFIG_HOME` (normally `~/.config`) if the
destination files are missing. If a file already exists, it warns when the contents differ, ignoring
formatting and dictionary key order. Warnings don't block the apply or overwrite local settings.

## Save UI changes back to Nix

- **Tinycast:** Change the setting in the app. Tinycast writes `tinycast/settings.json` directly.
- **Vorssaint:** Change the setting in the app, then use **Export settings** to replace
  `vorssaint/settings.plist`. The warning compares that export, not the live app preferences, so UI
  changes alone won't trigger it.

From the root of `nix-config`, run the copy command for the app you changed:

```sh
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}"
snapshots=modules/home-manager/darwin/app-settings

cp "$config_dir/tinycast/settings.json" "$snapshots/tinycast.json"
cp "$config_dir/vorssaint/settings.plist" "$snapshots/vorssaint.plist"
```

Run `just fmt`, then review `git diff -- "$snapshots"` for private settings before committing the
updated snapshot. No apply is needed to keep using the changes you already made in the app.

On a new Mac, Tinycast reads the seeded file directly. In Vorssaint, use **Import settings** and
select the seeded `vorssaint/settings.plist`.
