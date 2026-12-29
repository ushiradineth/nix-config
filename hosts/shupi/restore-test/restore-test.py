import argparse
import datetime
import fcntl
import hashlib
import itertools
import json
import os
from pathlib import Path
import pwd
import random
import re
import shutil
import shlex
import signal
import sqlite3
import stat
import subprocess
import sys
import threading
import time

SAMPLE_FILES = 10
SAMPLE_MAX_BYTES = 50 * 1000**2
# The leading bytes of each picture or video extension.
MAGIC = {
    ".jpg": lambda head: head.startswith(b"\xff\xd8\xff"),
    ".png": lambda head: head.startswith(b"\x89PNG\r\n\x1a\n"),
    ".webp": lambda head: head[:4] == b"RIFF" and head[8:12] == b"WEBP",
    ".heic": lambda head: head[4:8] == b"ftyp" and head[8:12] in (b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"),
    ".mp4": lambda head: head[4:8] == b"ftyp",
    # Older QuickTime files have no ftyp box.
    ".mov": lambda head: head[4:8] in (b"ftyp", b"moov", b"mdat", b"wide", b"free", b"skip"),
}
MAGIC[".jpeg"] = MAGIC[".jpg"]


class Failed(Exception):
    pass

started = time.monotonic()
scratch = None
scratch_identity = None
container_ids = []
host_clusters = []
failures = 0
samples = {}
settings = json.loads(Path(sys.argv[1]).read_text())
parser = argparse.ArgumentParser(
    prog="shupi-restore-test",
    description="Restore and check backups in private scratch space. Changes nothing live.",
    epilog="Run as root outside 01:30–03:30. Needs local database images and restore size + margin on /var/tmp. No services or containers are installed or scheduled.")
parser.add_argument("--only", action="append", choices=list(settings["backups"]), help="check this job only; repeat to select several (default: all four)")
parser.add_argument("--sample", action="store_true", help=f"critical-data only: restore up to {SAMPLE_FILES} random files per configured path instead of everything")
args = parser.parse_args(sys.argv[2:])
jobs = list(dict.fromkeys(args.only or settings["backups"]))
if args.sample and "critical-data" not in jobs:
    parser.error("--sample applies to critical-data, which --only leaves out")


def verdict(label, reason=None):
    global failures
    if reason:
        failures += 1
        print(f"FAILED {label}: {reason}", flush=True)
    else:
        print(f"ok {label}", flush=True)


def run(argv, *, cwd=None, timeout=3600, capture=False, env=None, consume=None):
    log = scratch / "command.log"
    with log.open("ab") as output:
        proc = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE if capture or consume else output,
                                stderr=output, start_new_session=True)
        try:
            if consume:
                # Stream large output line by line, with the same time limit.
                timer = threading.Timer(timeout, os.killpg, (proc.pid, signal.SIGKILL))
                timer.start()
                try:
                    for line in proc.stdout:
                        consume(line)
                    proc.wait()
                finally:
                    timer.cancel()
            else:
                data, _ = proc.communicate(timeout=timeout)
            if proc.returncode:
                raise Failed("command failed (private output suppressed)")
            return data.decode() if capture else None
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()


def quiet_environment():
    # Inherited client variables must never redirect a probe to a live database.
    return {key: value for key, value in os.environ.items()
            if not key.startswith(("PG", "RESTIC_", "MYSQL", "DOCKER_"))}


def guard():
    now = datetime.datetime.now()
    if 90 <= now.hour * 60 + now.minute <= 210:
        raise Failed("refused during 01:30–03:30 local backup window")
    active = run(["systemctl", "list-units", "--all", "--no-legend", "--plain",
                  "--state=active,activating,deactivating,reloading", "restic*.service", "dump*.service"], capture=True)
    if active.strip():
        raise Failed("refused: a restic or dump unit is active")


def restic(job, *arguments, capture=False, consume=None):
    cfg = settings["backups"][job]
    argv = ["restic", "--no-lock", "--cache-dir", str(scratch / "cache"),
            "--repo", cfg["repository"], "--password-file", cfg["passwordFile"]]
    for option in cfg["extraOptions"]:
        parsed = shlex.split(option)
        if len(parsed) != 1:
            raise Failed("unsupported configured restic option")
        argv += ["--option", parsed[0]]
    return run(argv + list(arguments), capture=capture, consume=consume, timeout=43200, env=quiet_environment())


def regular(path, root):
    try:
        path.resolve(strict=True).relative_to(root.resolve())
        return stat.S_ISREG(path.lstat().st_mode) and path.stat().st_size > 0
    except (ValueError, OSError):
        return False


def sqlite_check(path, root, label):
    if not regular(path, root):
        verdict(label, "missing, empty or unsafe SQLite file")
        return
    if any(Path(str(path) + suffix).is_symlink() for suffix in ("-wal", "-shm", "-journal")):
        verdict(label, "unsafe SQLite sidecar; integrity check skipped")
        return
    try:
        with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
            result = db.execute("PRAGMA integrity_check").fetchall()
        verdict(label, None if result == [("ok",)] else "SQLite integrity_check failed")
    except sqlite3.Error:
        verdict(label, "SQLite integrity_check failed")


def scan_sqlite(root, job):
    count = 0
    for directory, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [d for d in dirs if not (Path(directory) / d).is_symlink()]
        for name in files:
            path = Path(directory) / name
            if not regular(path, root):
                if path.suffix.lower() in (".db", ".sqlite", ".sqlite3"):
                    verdict(f"{job} SQLite {path.relative_to(root)}", "empty or unsafe SQLite candidate")
                continue
            try:
                with path.open("rb") as handle:
                    header = handle.read(20)
            except OSError:
                verdict(f"{job} file {path.relative_to(root)}", "file could not be read; SQLite check skipped")
                continue
            is_sqlite = header[:16] == b"SQLite format 3\x00"
            # BoltDB/bbolt magic follows the 16-byte page header.
            if not is_sqlite and header[16:20] == b"\xed\xda\x0c\xed":
                print(f"{job} {path.relative_to(root)}: not SQLite, not tested", flush=True)
                continue
            if is_sqlite or path.suffix.lower() in (".db", ".sqlite", ".sqlite3"):
                count += 1
                sqlite_check(path, root, f"{job} SQLite {path.relative_to(root)}")
    print(f"{job}: checked {count} SQLite candidates", flush=True)


def remove_container(cid):
    try:
        owner = run(["docker", "--host=unix:///var/run/docker.sock", "inspect", "--format",
                     '{{index .Config.Labels "shupi-restore-test"}}', cid], capture=True,
                    timeout=60, env=quiet_environment()).strip()
        if owner != scratch.name:
            raise Failed("container does not belong to this run")
        run(["docker", "--host=unix:///var/run/docker.sock", "rm", "-f", "-v", cid], timeout=60, env=quiet_environment())
    except Failed:
        # --rm can already have removed a completed container.
        remaining = run(["docker", "--host=unix:///var/run/docker.sock", "ps", "-aq", "--no-trunc"], capture=True, timeout=60, env=quiet_environment()).splitlines()
        if cid in remaining:
            raise
    container_ids.remove(cid)


def stop_host_cluster(work):
    if (work / "cluster/postmaster.pid").exists():
        env = quiet_environment()
        env["PATH"] = settings["postgresBin"] + ":" + env["PATH"]
        run(["runuser", "-u", settings["postgresUser"], "--", settings["postgresBin"] + "/pg_ctl",
             "-D", str(work / "cluster"), "-m", "immediate", "-w", "stop"], cwd=work, env=env, timeout=60)
    host_clusters.remove(work)


def database(path, root):
    name = path.name
    label = f"db-dumps {name}"
    if not regular(path, root):
        verdict(label, "missing, empty or unsafe dump; load skipped")
        return
    if name == "cued.db":
        sqlite_check(path, root, label)
        return
    if container_ids or host_clusters:
        verdict(label, "skipped: previous throwaway database cleanup failed")
        return
    work = scratch / ("database-" + name)
    work.mkdir()
    shutil.copyfile(path, work / "input")
    kind = "all" if name in ("umami.sql", "immich.sql") else "custom" if name.endswith(".dump") else "plain"
    role = {"forgejo.sql": "forgejo", "wakapi.sql": "wakapi", "atuin.dump": "atuin", "snapotter.dump": "snapotter"}.get(name, "postgres")
    worker = settings["workers"]["mariadb" if name == "seafile.sql" else "postgres"]
    shutil.copyfile(worker, work / "worker")
    env = quiet_environment() | {"DUMP_KIND": kind, "DUMP_ROLE": role, "DUMP_NAME": name}
    cid = None
    cidfile = scratch / ("container-" + name + ".cid")
    stage = "backup window or active unit prevents database check"
    try:
        guard()
        if name in ("atuin.dump", "wakapi.sql"):
            stage = "host PostgreSQL import or table/row check failed"
            user = pwd.getpwnam(settings["postgresUser"])
            for child in [work, *work.iterdir()]:
                os.chown(child, user.pw_uid, user.pw_gid)
            env["PATH"] = settings["postgresBin"] + ":" + env["PATH"]
            host_clusters.append(work)
            try:
                run(["runuser", "-u", settings["postgresUser"], "--", shutil.which("env"), "PATH=" + env["PATH"],
                     shutil.which("bash"), "worker"], cwd=work, env=env)
            finally:
                # pg_ctl's daemon has its own session; stop exactly our scratch cluster.
                stop_host_cluster(work)
        else:
            image = settings["images"][name]
            docker = ["docker", "--host=unix:///var/run/docker.sock"]
            stage = "required database image is not available locally"
            run(docker + ["image", "inspect", image], env=quiet_environment(), timeout=60)
            # Only this writable work directory is mounted. The restored input is a
            # separate read-only bind; no live paths or daemon socket enter the container.
            (work / "input").chmod(0o444)
            (work / "worker").chmod(0o555)
            work.chmod(0o777)
            command = docker + ["create", "--pull=never", "--network", "none", "--rm",
                "--cidfile", str(cidfile),
                "--label", "shupi-restore-test=" + scratch.name,
                "--name", scratch.name + "-" + name.replace(".", "-"),
                "--memory=768m", "--memory-swap=768m", "--cpus=1", "--pids-limit=256",
                "--cpu-shares=2", "--blkio-weight=10",
                "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=128m", "--shm-size=128m",
                "--user", "mysql" if name == "seafile.sql" else "postgres",
                "--mount", f"type=bind,src={work},dst=/work",
                "--mount", f"type=bind,src={work / 'input'},dst=/work/input,readonly",
                "--mount", f"type=bind,src={work / 'worker'},dst=/work/worker,readonly",
                "--workdir", "/work", "--env", "DUMP_KIND=" + kind, "--env", "DUMP_ROLE=" + role, "--env", "DUMP_NAME=" + name,
                "--entrypoint", "/bin/bash", image, "/work/worker"]
            if name == "immich.sql":
                # Reuse the image-specific preload arguments from the live definition.
                command += settings["immichCommand"][1:]
            stage = "throwaway database container creation failed"
            cid = run(command, capture=True, env=quiet_environment(), timeout=60).strip()
            if not re.fullmatch(r"[0-9a-f]{64}", cid):
                raise Failed("invalid throwaway container id")
            container_ids.append(cid)
            stage = "database import or table/row check failed"
            run(docker + ["start", "--attach", cid], env=quiet_environment())
        counts = (work / "result").read_text().strip()
        if not re.fullmatch(r"[1-9][0-9]* [1-9][0-9]*", counts):
            raise Failed("no application tables or rows")
        tables, rows = counts.split()
        verdict(f"{label}: {tables} tables, {rows} rows")
    except (Failed, OSError, subprocess.TimeoutExpired):
        verdict(label, stage + "; later checks continue")
    finally:
        if cid in container_ids:
            remove_container(cid)
            cidfile.unlink(missing_ok=True)


def pick(job, snapshot, configured):
    """Return (chosen (path, size) pairs, file count, byte count) from a streamed listing."""
    base = configured.rstrip("/")
    salt = os.urandom(16)
    # Reservoirs for a random SAMPLE_FILES of the direct children, so memory stays bounded.
    groups = {}
    files = total = 0

    def consume(line):
        nonlocal files, total
        node = json.loads(line)
        path = node.get("path", "")
        if node.get("type") != "file" or not (path == base or path.startswith(base + "/")):
            return
        size = node.get("size", 0)
        files += 1
        total += size
        # U+FFFD stands for bytes JSON cannot carry; such a name cannot be matched exactly.
        if not 0 < size <= SAMPLE_MAX_BYTES or "\ufffd" in path:
            return
        child, below, _ = path[len(base) + 1:].partition("/")
        key = hashlib.sha256(salt + (child if below else "").encode()).digest()
        if key not in groups and len(groups) == SAMPLE_FILES:
            last = max(groups)
            if key > last:
                return
            del groups[last]
        group = groups.setdefault(key, [0, []])
        group[0] += 1
        if len(group[1]) < SAMPLE_FILES:
            group[1].append((path, size))
        elif (slot := random.randrange(group[0])) < SAMPLE_FILES:
            group[1][slot] = (path, size)

    restic(job, "ls", "--json", "--recursive", snapshot, configured, consume=consume)
    pools = [groups[key][1] for key in sorted(groups)]
    for pool in pools:
        random.shuffle(pool)
    turns = itertools.chain.from_iterable(itertools.zip_longest(*pools))
    return [item for item in turns if item][:SAMPLE_FILES], files, total


def check_sample(job, snapshot, root):
    for configured, (_, files, _) in samples.items():
        if not files:
            verdict(f"{job} path {configured}", "configured path missing or empty in snapshot")
    # restic reads --include as a pattern; escape its wildcards so each matches one name.
    includes = ["--include=" + re.sub(r"([\\*?\[])", r"\\\1", path)
                for chosen, _, _ in samples.values() for path, _ in chosen]
    # Without an --include, restic would restore the whole snapshot.
    if includes:
        try:
            guard()
            restic(job, "restore", snapshot, "--target", str(root), "--verify", *includes)
        except (Failed, subprocess.TimeoutExpired):
            verdict(job, "sample restore failed; file checks skipped")
            return
        verdict(f"{job} verified sample restore")
    for configured, (chosen, files, total) in samples.items():
        bad = other = unknown = 0
        for name, size in chosen:
            path = root / name.lstrip("/")
            try:
                if not regular(path, root) or path.stat().st_size != size:
                    bad += 1
                    continue
                promised = MAGIC.get(path.suffix.lower())
                if promised is None:
                    unknown += 1
                    continue
                with path.open("rb") as handle:
                    head = handle.read(12)
                # Photos are often mislabelled (HEIC data named .jpg); only unrecognised bytes fail.
                if not promised(head):
                    if any(known(head) for known in MAGIC.values()):
                        other += 1
                    else:
                        bad += 1
            except OSError:
                bad += 1
        print(f"{job} path {configured}: SAMPLE of {len(chosen)} of {files} files, "
              f"{sum(size for _, size in chosen)} of {total} bytes; "
              f"{other} other type than its name says, {unknown} not identified", flush=True)
        if chosen:
            verdict(f"{job} path {configured} sample files",
                    f"{bad} of {len(chosen)} missing, wrong size or not a recognised picture or video" if bad else None)
        elif files:
            verdict(f"{job} path {configured}", "nothing checked: no file could be picked (all empty or over 50 MB)")


def check_job(job, snapshot):
    root = scratch / job
    root.mkdir()
    if args.sample and job == "critical-data":
        print(f"Restoring a SAMPLE of {job}, not the whole snapshot…", flush=True)
        check_sample(job, snapshot, root)
        return
    print(f"Restoring {job} (content verification enabled)…", flush=True)
    try:
        guard()
        restic(job, "restore", snapshot, "--target", str(root), "--verify")
    except (Failed, subprocess.TimeoutExpired):
        verdict(job, "restore failed; path and database checks skipped")
        return
    verdict(f"{job} verified restore")
    for configured in settings["backups"][job]["paths"]:
        path = root / configured.lstrip("/")
        try:
            path.resolve(strict=True).relative_to(root)
            nonempty = regular(path, root) or (path.is_dir() and not path.is_symlink() and any(path.iterdir()))
        except (ValueError, OSError):
            nonempty = False
        verdict(f"{job} path {configured}", None if nonempty else "configured path missing or empty in snapshot")
    if job in ("app-data", "config"):
        scan_sqlite(root, job)
    elif job == "db-dumps":
        dumpdir = root / settings["backups"]["db-dumps"]["paths"][0].lstrip("/")
        expected = ["forgejo.sql", "umami.sql", "immich.sql", "snapotter.dump", "seafile.sql", "atuin.dump", "wakapi.sql", "cued.db"]
        for name in expected:
            print(f"Checking {name}…", flush=True)
            try:
                database(dumpdir / name, root)
            except (Failed, OSError, subprocess.TimeoutExpired):
                verdict(f"db-dumps {name}", "check or cleanup failed; later dumps continue")
        if dumpdir.resolve().is_relative_to(root) and dumpdir.is_dir() and not dumpdir.is_symlink():
            for path in sorted(dumpdir.iterdir()):
                if path.name not in expected:
                    print(f"db-dumps {path.name}: old, not tested", flush=True)


def interrupted(signum, frame):
    raise KeyboardInterrupt


def main():
    global scratch, scratch_identity
    if os.geteuid() != 0:
        raise Failed("run as root: sudo shupi-restore-test")
    # Lock the existing directory inode, creating no lock file outside scratch.
    lock = os.open("/var/tmp", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(lock)
        raise Failed("another run holds the restore-test lock")
    os.umask(0o077)
    blocked = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM})
    try:
        scratch = Path(subprocess.check_output(
            ["mktemp", "-d", str(Path("/var/tmp") / "shupi-restore-test-XXXXXXXXXX")], text=True).strip())
        scratch_identity = (scratch.stat().st_dev, scratch.stat().st_ino)
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, blocked)
    os.chmod(scratch, 0o700)
    user = pwd.getpwnam(settings["postgresUser"])
    os.chown(scratch, user.pw_uid, user.pw_gid)
    for key in list(os.environ):
        if key.startswith(("PG", "RESTIC_", "MYSQL", "DOCKER_")):
            del os.environ[key]
    os.environ["HOME"] = str(scratch)
    os.environ["TMPDIR"] = str(scratch)
    os.environ["XDG_CACHE_HOME"] = str(scratch / "cache")
    # SSH otherwise expands ~ using the root account, regardless of HOME.
    # Keep connection multiplexing and known-host updates away from live paths.
    ssh = shutil.which("ssh")
    bindir = scratch / "bin"
    bindir.mkdir()
    (bindir / "ssh").write_text(
        "#!/usr/bin/env bash\nexec " + shlex.quote(ssh)
        + " -F /dev/null -o UserKnownHostsFile=/dev/null -o GlobalKnownHostsFile=/etc/ssh/ssh_known_hosts"
        + " -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ControlMaster=no -o ControlPath=none"
        + ' -o PermitLocalCommand=no "$@"\n')
    (bindir / "ssh").chmod(0o700)
    os.environ["PATH"] = str(bindir) + ":" + os.environ["PATH"]
    os.nice(19)
    run(["ionice", "-c", "3", "-p", str(os.getpid())], timeout=30)
    guard()
    snapshots = {}
    total = 0
    dbsize = 0
    for job in jobs:
        print(f"Inspecting latest {job} snapshot…", flush=True)
        try:
            tags = settings["backups"][job]["tags"]
            if job not in tags:
                raise Failed("job tag absent from configured backup arguments")
            found = json.loads(restic(job, "snapshots", "--json", "--tag", ",".join(tags), "--latest", "1", capture=True))
            if not found:
                raise Failed("no snapshot with the configured job tags; restore skipped")
            snap = max(found, key=lambda value: value["time"])
            age = (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(snap["time"].replace("Z", "+00:00"))).total_seconds()
            verdict(f"{job} snapshot age {age / 3600:.1f} hours", "snapshot older than 48 hours" if age > 172800 else "snapshot time is in the future" if age < -300 else None)
            snapshot = snap["id"]
            if args.sample and job == "critical-data":
                print(f"Listing {job} to pick a sample…", flush=True)
                for configured in settings["backups"][job]["paths"]:
                    samples[configured] = pick(job, snapshot, configured)
                size = sum(length for chosen, _, _ in samples.values() for _, length in chosen)
            else:
                info = json.loads(restic(job, "stats", snapshot, "--mode", "restore-size", "--json", capture=True))
                size = info["total_size"]
            if not isinstance(size, int) or size < 0:
                raise Failed("invalid restore size")
            total += size
            if job == "db-dumps":
                dbsize = size
            snapshots[job] = snapshot
        except (Failed, ValueError, KeyError, subprocess.TimeoutExpired) as error:
            verdict(job, str(error) if isinstance(error, Failed) else "snapshot/stat inspection failed; restore skipped")
    margin = max(4 * 1024**3, total // 2, dbsize * 3)
    free = shutil.disk_usage(scratch).free
    if free < total + margin:
        raise Failed(f"insufficient scratch space: {free} bytes free, {total + margin} required (restore plus margin)")
    print(f"Scratch: {scratch}; restore {total} bytes + {margin} bytes margin", flush=True)
    for job, snapshot in snapshots.items():
        try:
            check_job(job, snapshot)
        except (Failed, OSError, sqlite3.Error, subprocess.TimeoutExpired):
            verdict(job, "check failed; later jobs continue")
    # Keep the directory lock alive through cleanup.
    return lock


signal.signal(signal.SIGINT, interrupted)
signal.signal(signal.SIGTERM, interrupted)
lock_fd = None
try:
    lock_fd = main()
except KeyboardInterrupt:
    verdict("run", "interrupted; unfinished checks skipped")
except (Failed, OSError, KeyError, ValueError, subprocess.TimeoutExpired) as error:
    verdict("run", str(error) if isinstance(error, Failed) else "prerequisite or command failed; unfinished checks skipped")
except Exception:
    verdict("run", "unexpected failure; unfinished checks skipped")
finally:
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    if scratch is not None:
        cleanup_safe = True
        for work in list(host_clusters):
            try:
                stop_host_cluster(work)
            except (Failed, OSError, subprocess.TimeoutExpired):
                verdict("cleanup", "could not stop scratch PostgreSQL; scratch retained")
        for cidfile in scratch.glob("container-*.cid"):
            try:
                cid = cidfile.read_text().strip()
                if not re.fullmatch(r"[0-9a-f]{64}", cid):
                    raise Failed("invalid container id")
                if cid not in container_ids:
                    container_ids.append(cid)
            except (Failed, OSError):
                cleanup_safe = False
                verdict("cleanup", "unreadable container id; scratch retained")
        for cid in list(container_ids):
            try:
                remove_container(cid)
            except (Failed, OSError, subprocess.TimeoutExpired):
                verdict("cleanup", "could not remove a tracked throwaway container; scratch retained")
        if cleanup_safe and not container_ids and not host_clusters:
            # Match exactly the one mktemp directory, never an ancestor or symlink.
            try:
                safe = (scratch.parent == Path("/var/tmp")
                        and re.fullmatch(r"shupi-restore-test-[A-Za-z0-9]{10}", scratch.name)
                        and not scratch.is_symlink()
                        and (scratch.stat().st_dev, scratch.stat().st_ino) == scratch_identity)
                if not safe:
                    raise Failed("unsafe scratch path")
                run(["rm", "-rf", "--one-file-system", "--", str(scratch)], timeout=300)
            except (Failed, OSError, subprocess.TimeoutExpired):
                verdict("cleanup", "scratch removal failed or unsafe path refused")
    if lock_fd is not None:
        os.close(lock_fd)
    sampled = " (critical-data was only a SAMPLE)" if args.sample else ""
    print(f"{'FAILED' if failures else 'ok'} restore test{sampled}: {failures} failed checks; {time.monotonic() - started:.1f}s total", flush=True)
sys.exit(1 if failures else 0)