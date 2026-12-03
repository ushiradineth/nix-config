{pkgs}:
# Print the newest tagged snapshot's Unix timestamp, or nothing for a successful empty listing.
pkgs.writeScript "latest-shu-code-snapshot" ''
  #!${pkgs.python3}/bin/python3
  import json
  import subprocess
  import sys
  from datetime import datetime

  result = subprocess.run(
      [
          "${pkgs.restic}/bin/restic", "--no-lock", "--no-cache", *sys.argv[1:],
          "snapshots", "--latest", "1", "--tag", "shu-code", "--json",
      ],
      capture_output=True,
      text=True,
  )
  sys.stderr.write(result.stderr)
  # Restic can exit 0 after ignoring unreadable snapshot metadata.
  if result.returncode or any(line.startswith('Ignoring "') for line in result.stderr.splitlines()):
      sys.exit(result.returncode or 1)

  snapshots = json.loads(result.stdout)
  if snapshots:
      latest = max(datetime.fromisoformat(snapshot["time"]) for snapshot in snapshots)
      print(int(latest.timestamp()))
''
