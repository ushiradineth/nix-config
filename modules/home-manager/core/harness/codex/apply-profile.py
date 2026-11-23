import os
import stat
import sys
from collections.abc import MutableMapping
from pathlib import Path
from tempfile import NamedTemporaryFile

import tomlkit


def merge_managed(current, managed):
    for key, value in managed.items():
        if isinstance(value, MutableMapping) and isinstance(current.get(key), MutableMapping):
            merge_managed(current[key], value)
        elif key not in current or current[key] != value:
            current[key] = value


def apply_profile(template: Path, target: Path):
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        mode = target.lstat().st_mode
    except FileNotFoundError:
        mode = 0

    if stat.S_ISLNK(mode):
        # An older activation may have left the Home Manager symlink behind.
        link = target.readlink()
        if not (
            link.parent.parent.parent == template.parent
            and link.parent.parent.name.endswith("-home-manager-files")
            and link.parent.name == ".codex"
            and link.name == target.name
        ):
            raise ValueError(f"Refusing to replace non-managed profile symlink: {target}")
    elif mode and not stat.S_ISREG(mode):
        raise ValueError(f"Expected a regular Codex profile: {target}")

    original = target.read_text(encoding="utf-8") if stat.S_ISREG(mode) else ""
    current = tomlkit.parse(original)
    merge_managed(current, tomlkit.parse(template.read_text(encoding="utf-8")))
    updated = tomlkit.dumps(current)
    if original == updated and mode & 0o777 == 0o600:
        return

    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(updated)
            file.close()
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    apply_profile(Path(sys.argv[1]), Path(sys.argv[2]))
