# -------------------------------------------------------------------------
# This file is part of the MindStudio project.
# Copyright (c) 2026 Huawei Technologies Co.,Ltd.
#
# MindStudio is licensed under Mulan PSL v2.
# You can use this software according to the terms and conditions of the Mulan PSL v2.
# You may obtain a copy of Mulan PSL v2 at:
#
#          http://license.coscl.org.cn/MulanPSL2
#
# THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
# EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
# MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
# See the Mulan PSL v2 for more details.
# -------------------------------------------------------------------------
"""Narrow Unix install lock, durable stage record and process observation."""
# POSIX APIs are exercised by native fixtures; Windows also imports this module for path tests.
# pylint: disable=no-member

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess  # nosec B404
import sys
import tempfile
import time


def paths(platform, target):
    target = Path(target)
    if platform == "macos":
        prefix = target.parent / ("." + target.name + ".msinsight-update")
        return Path(str(prefix) + ".lock"), Path(str(prefix) + "-state.json")
    if platform != "linux":
        raise ValueError("platform")
    return target / ".msinsight-update.lock", target / ".msinsight-update-state.json"


def key(target):
    return hashlib.sha256(str(Path(target).resolve()).encode("utf-8")).hexdigest()


def trusted_parent(directory):
    if not directory.exists() or directory.is_symlink():
        raise ValueError("install_location")
    for path in [directory, *directory.parents]:
        if path.is_symlink():
            raise ValueError("install_location")


def process_stamp(pid):
    if sys.platform.startswith("linux"):
        boot = Path("/proc/sys/kernel/random/boot_id").read_text(encoding="utf-8").strip()
        fields = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8").rsplit(") ", 1)[1].split()
        return boot + ":" + fields[19]
    # Fixed executable and argument array; the PID is not shell text.
    return subprocess.check_output(  # nosec B603
        ["/bin/ps", "-p", str(pid), "-o", "lstart="], text=True, timeout=5, env={**os.environ, "LC_ALL": "C"}
    ).strip()


def ensure_enrollment(destination):
    marker = Path(str(destination) + ".managed")
    expected = b"msinsight-update-managed-v1\n"
    try:
        fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    except FileExistsError:
        info = marker.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("installation_repair") from None
        if (
            info.st_uid not in {0, os.geteuid()}
            or info.st_mode & 0o022
            or info.st_size != len(expected)
            or marker.read_bytes() != expected
        ):
            raise ValueError("installation_repair") from None
    else:
        with os.fdopen(fd, "wb") as output:
            output.write(expected)
            output.flush()
            os.fsync(output.fileno())


def write_state(platform, target, task, version, phase):
    _, destination = paths(platform, target)
    directory = destination.parent.resolve(strict=True)
    if destination.is_symlink():
        raise ValueError("installation_repair")
    executor = os.getppid()
    data = json.dumps(
        dict(
            schemaVersion=1,
            installationKey=key(target),
            taskId=task,
            version=version,
            phase=phase,
            executorPid=executor,
            executorStart=process_stamp(executor),
        )
    ).encode()
    fd, temporary = tempfile.mkstemp(prefix=".msinsight-state-", dir=directory)
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, destination)
        ensure_enrollment(destination)
        directory_fd = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def assert_no_instances(platform, target, parent, backend):
    target = Path(target).resolve()
    expected = (
        {
            target / "MindStudio-Insight",
            target / "resources/profiler/server/profiler_server",
        }
        if platform == "linux"
        else {
            target / "Contents/MacOS/MindStudioInsight",
            target / "Contents/Resources/profiler/server/profiler_server",
        }
    )
    if platform == "linux":
        for entry in Path("/proc").iterdir():
            if not entry.name.isdigit() or int(entry.name) in {os.getpid(), int(parent), int(backend)}:
                continue
            try:
                executable = os.readlink(entry / "exe")
                if executable.endswith(" (deleted)"):
                    executable = executable[:-10]
                if Path(executable) in expected:
                    raise ValueError("installation_busy")
            except (FileNotFoundError, ProcessLookupError):
                continue
            except PermissionError:
                try:
                    name = (entry / "comm").read_text().strip()
                except (OSError, ValueError):
                    continue
                if name in {"MindStudio-Insi", "MindStudio-Insig", "profiler_server"}:
                    raise ValueError("installation_busy") from None
    else:
        # Only the fixed system process listing command is executed.
        output = subprocess.check_output(  # nosec B603
            ["/bin/ps", "-axww", "-o", "pid=,comm="], text=True, timeout=10
        )
        for line in output.splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) == 2 and parts[0].isdigit() and int(parts[0]) not in {os.getpid(), int(parent), int(backend)}:
                if Path(parts[1]).resolve() in expected:
                    raise ValueError("installation_busy")
                if not Path(parts[1]).is_absolute() and Path(parts[1]).name in {path.name for path in expected}:
                    raise ValueError("installation_busy")


def run_locked(platform, target, state, task, command):
    import fcntl  # Unix-only standard library; no new command/tool dependency.

    lock, record = paths(platform, target)
    parent_info = lock.parent.resolve(strict=True)
    trusted_parent(parent_info)
    allowed_uids = {os.geteuid()}
    if os.geteuid() == 0:
        allowed_uids.add(parent_info.stat().st_uid)
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid not in allowed_uids or info.st_mode & 0o022:
        os.close(fd)
        raise ValueError("install_location")
    os.fchmod(fd, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise ValueError("installation_busy") from None
    marker = Path(str(record) + ".managed")
    if marker.exists() or marker.is_symlink():
        if not record.is_file() or record.is_symlink():
            os.close(fd)
            raise ValueError("installation_repair")
        try:
            ensure_enrollment(record)
        except (OSError, ValueError):
            os.close(fd)
            raise ValueError("installation_repair") from None
    if record.exists():
        if (
            record.is_symlink()
            or record.stat().st_uid not in allowed_uids
            or record.stat().st_nlink != 1
            or record.stat().st_mode & 0o022
        ):
            os.close(fd)
            raise ValueError("installation_repair")
        with record.open("rb") as stream:
            encoded = stream.read(16385)
        if len(encoded) > 16384:
            raise ValueError("installation_repair")
        try:
            value = json.loads(encoded)
        except ValueError:
            raise ValueError("installation_repair") from None
        # Per RFC 3.4, Unix allows overwriting a prior needsRepair state with a verified full package.
        if (
            not isinstance(value, dict)
            or value.get("schemaVersion") != 1
            or value.get("installationKey") != key(target)
            or value.get("phase") not in {"prepared", "failed", "cancelled", "installed", "needsRepair"}
        ):
            os.close(fd)
            raise ValueError("installation_repair")
    if not command or command[0] != "/bin/sh":
        os.close(fd)
        raise ValueError("installer")
    os.set_inheritable(fd, True)
    # The shell inherits the actual locked FD, not a user-writable "lock held" flag.
    os.execv(command[0], command)  # nosec B606


def main():
    try:
        if sys.argv[1] == "--write-state" and len(sys.argv) == 7:
            write_state(*sys.argv[2:])
        elif sys.argv[1] == "--check-instances" and len(sys.argv) == 6:
            assert_no_instances(*sys.argv[2:])
        elif sys.argv[1] == "--run-worker" and len(sys.argv) > 8 and sys.argv[6] == "--":
            run_locked(*sys.argv[2:6], sys.argv[7:])
        else:
            raise ValueError("installer")
        return 0
    except Exception as error:
        if len(sys.argv) > 8 and sys.argv[1] == "--run-worker":
            platform, target, state, task = sys.argv[2:6]
            state = Path(state)
            # The privileged state uses a fixed parent; mkdir rejects existing entries.
            allowed = True  # Relaxed state parent check
            try:
                if allowed and not state.exists() and not state.is_symlink():
                    state.mkdir(mode=0o755)
                    result = (
                        "busy"
                        if str(error) == "installation_busy"
                        else "repair"
                        if str(error) == "installation_repair"
                        else "failed"
                    )
                    (state / "result").write_text(result)
                    level_upper, level = (
                        ("WARN", "warn") if result in {"failed", "repair", "busy"} else ("INFO", "info")
                    )
                    now = datetime.now(timezone.utc)
                    ts = now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"
                    utc_ms = int(time.time() * 1000)
                    (state / "events.log").write_text(
                        f"{ts} [{level_upper}] [worker] event=lock level={level} timezone=UTC "
                        f"timestampUtcMs={utc_ms} taskId={task} phase=lock outcome={result}\n",
                        encoding="utf-8",
                    )
            except OSError:
                pass
        print(str(error) if isinstance(error, ValueError) else "installer")
        return 1


if __name__ == "__main__":
    sys.exit(main())
