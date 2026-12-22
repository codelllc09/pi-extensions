#!/usr/bin/env python3
"""Write task progress for pi-taskwatcher.

With session isolation enabled, the footer shows tasks owned by the session.
Pass its ID when creating a task, or use /task-status claim <id> in pi.
Later updates preserve the owner. For sync, set the owner on the task first.

Run from the package directory with PI_SESSION_ID set.
  python3 scripts/task_status.py set --id asr --label Transcribe --total 153 --owner "$PI_SESSION_ID"
  python3 scripts/task_status.py bump --id asr
  python3 scripts/task_status.py sync --id asr --done-file out/_done.json
  python3 scripts/task_status.py done --id asr
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager, suppress
import errno
import json
import math
import os
import re
import stat
import sys
import tempfile
import time


TASK_ID_PATTERN = r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}"


def valid_task_id(value: str) -> str:
    if not re.fullmatch(TASK_ID_PATTERN, value):
        raise argparse.ArgumentTypeError(f"expected a task ID matching {TASK_ID_PATTERN}")
    return value


def add_progress_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--id", type=valid_task_id, required=True, help="unique task id (file name)")
    parser.add_argument("--label", help="footer display name")
    parser.add_argument("--total", type=int, help="total units")
    parser.add_argument("--note", help="extra info (≤24 chars advised)")
    parser.add_argument("--unit", help="unit, e.g. lec/posts/MB (listing only)")
    parser.add_argument("--owner", help="owning session id (conversation isolation; absent = ownerless)")
    parser.add_argument("-q", "--quiet", action="store_true", help="no output")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Generic task-progress writer (pairs with taskwatcher.ts)")
    parser.add_argument("--status-dir", help="override the status dir (default ~/.pi/agent/status)")
    commands = parser.add_subparsers(dest="cmd", required=True)

    set_parser = commands.add_parser("set", help="write/update progress")
    add_progress_arguments(set_parser)
    set_parser.add_argument("--done", type=int)

    bump_parser = commands.add_parser("bump", help="done += N (default +1)")
    add_progress_arguments(bump_parser)
    bump_parser.add_argument("--by", type=int, default=1)

    done_parser = commands.add_parser("done", help="mark complete")
    add_progress_arguments(done_parser)

    sync_parser = commands.add_parser("sync", help="count progress from a done-file")
    add_progress_arguments(sync_parser)
    sync_parser.add_argument("--done-file", required=True)
    sync_parser.add_argument("--only-ok", action="store_true", help="count only entries with ok set to true")

    remove_parser = commands.add_parser("rm", help="remove the status")
    remove_parser.add_argument("--id", type=valid_task_id, required=True)

    commands.add_parser("ls", help="list all statuses")
    return parser


def configure_output() -> None:
    # Windows pipes often default to a legacy code page (GBK/cp1252); keep output UTF-8.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            pass


def main() -> int:
    configure_output()
    parser = build_parser()
    args = parser.parse_args()
    command = args.cmd
    status_dir = resolve_status_dir(args.status_dir)

    if command == "set":
        return set_progress(status_dir, args)
    if command == "bump":
        return increment_progress(status_dir, args)
    if command == "done":
        return mark_complete(status_dir, args)
    if command == "sync":
        return sync_progress(status_dir, args)
    if command == "rm":
        return remove_task(status_dir, args.id)
    if command == "ls":
        return list_tasks(status_dir)

    parser.error(f"unknown command: {command}")


def resolve_status_dir(override: str | None) -> str:
    if override:
        return os.path.expanduser(override)
    return os.environ.get("PI_TASK_STATUS_DIR") or os.path.expanduser("~/.pi/agent/status")


def task_path(status_dir: str, task_id: str) -> str:
    return os.path.join(status_dir, task_id + ".json")


def open_regular_file(path: str, flags: int) -> int:
    # Never block on a pipe while holding the task lock.
    if os.path.islink(path):
        raise ValueError(f"refusing to open a symbolic link: {path}")
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    fd = os.open(path, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError(f"expected a regular file: {path}")
        return fd
    except BaseException:
        os.close(fd)
        raise


@contextmanager
def lock_task(status_dir: str, task_id: str):
    """Use the same lock directory and PID marker as taskwatcher.ts."""
    os.makedirs(status_dir, exist_ok=True)
    lock = os.path.join(status_dir, f".task-{task_id}.lock")
    with tempfile.TemporaryDirectory(dir=status_dir, prefix=".task-lock-") as staging:
        # Publish the marker with the directory. A rename cannot replace a nonempty lock.
        with open(os.path.join(staging, f"writer-{os.getpid()}"), "x"):
            pass
        for _ in range(100):
            try:
                os.rename(staging, lock)
                break
            except OSError as error:
                if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
                    raise
            remove_abandoned_lock(lock)
            time.sleep(0.01)
        else:
            raise TimeoutError(f'task "{task_id}" is busy — try again')
        try:
            yield
        finally:
            # Move our lock out of the way before cleaning up the private directory.
            os.rename(lock, staging)


def remove_abandoned_lock(lock: str) -> None:
    try:
        entries = os.listdir(lock)
        if len(entries) != 1:
            return
        writer = re.fullmatch(r"writer-([1-9][0-9]{0,9})", entries[0])
        if not writer or not writer_exited(int(writer[1])):
            return
        # Another process may have taken over. Only remove the dead writer's marker.
        os.unlink(os.path.join(lock, entries[0]))
        os.rmdir(lock)
    except OSError as error:
        if error.errno not in (errno.ENOENT, errno.ENOTEMPTY, errno.EEXIST):
            raise


def writer_exited(pid: int) -> bool:
    if os.name == "nt":
        # On Windows os.kill is not a safe way to probe a process.
        import _winapi
        try:
            handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
        except OSError as error:
            return error.winerror == 87  # ERROR_INVALID_PARAMETER: no such process.
        try:
            return _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_OBJECT_0
        finally:
            _winapi.CloseHandle(handle)

    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except (PermissionError, OverflowError):
        return False
    return False


def read_task(status_dir: str, task_id: str) -> dict:
    path = task_path(status_dir, task_id)
    try:
        with open(path, encoding="utf-8", opener=open_regular_file) as file:
            task = json.load(file)
    except FileNotFoundError:
        return {}
    except ValueError as error:
        raise ValueError(f"cannot read {path}: {error}") from error

    if not isinstance(task, dict):
        raise ValueError(f"invalid status in {path}: expected a JSON object")
    for field in ("done", "total", "updated"):
        if field == "updated" and field not in task:
            continue
        value = task.get(field)
        if type(value) is int or (isinstance(value, float) and math.isfinite(value)):
            continue
        raise ValueError(f"invalid status in {path}: expected numeric {field}")
    return task


def save_progress(status_dir: str, task_id: str, task: dict) -> None:
    task["id"] = task_id
    task["updated"] = int(time.time())
    path = task_path(status_dir, task_id)
    file = tempfile.NamedTemporaryFile("w", dir=status_dir, encoding="utf-8", delete=False)
    try:
        with file:
            json.dump(task, file, ensure_ascii=False)
        # Match task-files.ts: retry only replacement under the same task lock.
        for attempt in range(5):
            try:
                os.replace(file.name, path)
                break
            except OSError as error:
                if sys.platform != "win32" or attempt == 4 or getattr(error, "winerror", None) not in (5, 32, 33):
                    raise
                time.sleep(0.01 * 2**attempt)
    finally:
        with suppress(FileNotFoundError):
            os.unlink(file.name)


def report_progress(task: dict, quiet: bool) -> int:
    if not quiet:
        print(format_progress(task))
    return 0


def format_progress(task: dict) -> str:
    done = task.get("done", 0)
    total = task.get("total", 0)
    percent = round(done / total * 100) if total else 0
    mark = "✓" if total and done >= total else "◆"
    label = task.get("label", task.get("id"))
    unit = task.get("unit", "")
    note = f" · {task['note']}" if task.get("note") else ""
    return f"{mark} {label} {done}/{total}{unit} {percent}%{note}"


def set_progress(status_dir: str, args: argparse.Namespace) -> int:
    with lock_task(status_dir, args.id):
        task = read_task(status_dir, args.id)
        task["label"] = args.label or task.get("label") or args.id
        task["total"] = args.total if args.total is not None else task.get("total", 0)
        task["done"] = args.done if args.done is not None else task.get("done", 0)
        if args.note is not None:
            task["note"] = args.note
        if args.unit:
            task["unit"] = args.unit
        if args.owner and not task.get("owner"):
            task["owner"] = args.owner
        save_progress(status_dir, args.id, task)
    return report_progress(task, args.quiet)


def increment_progress(status_dir: str, args: argparse.Namespace) -> int:
    with lock_task(status_dir, args.id):
        task = read_task(status_dir, args.id)
        if not task and args.total is None:
            print(
                f"no such task: {args.id} "
                "(bump needs an existing task, or pass --total to create it)",
                file=sys.stderr,
            )
            return 1

        if not task:
            task = {"label": args.label or args.id}
        elif args.label:
            task["label"] = args.label
        if args.total is not None:
            task["total"] = args.total
        previous = task.get("done", 0)
        total = task["total"]
        # Stop at the total without reducing a higher count from another script.
        if total > 0 and args.by > 0:
            limit = max(previous, total)
            task["done"] = min(previous + args.by, limit)
        else:
            task["done"] = previous + args.by
        if args.note is not None:
            task["note"] = args.note
        if args.unit:
            task["unit"] = args.unit
        if args.owner and not task.get("owner"):
            task["owner"] = args.owner
        save_progress(status_dir, args.id, task)
    return report_progress(task, args.quiet)


def mark_complete(status_dir: str, args: argparse.Namespace) -> int:
    with lock_task(status_dir, args.id):
        task = read_task(status_dir, args.id)
        if not task:
            print(f"no such task: {args.id}", file=sys.stderr)
            return 1
        # For an open-ended task the final count becomes its total.
        if task["total"] <= 0:
            task["total"] = args.total if args.total and args.total > 0 else task["done"]
            if task["total"] <= 0:
                print("done needs a positive count or --total", file=sys.stderr)
                return 1
        task["done"] = max(task["done"], task["total"])
        if args.label:
            task["label"] = args.label
        if args.note is not None:
            task["note"] = args.note
        if args.owner and not task.get("owner"):
            task["owner"] = args.owner
        save_progress(status_dir, args.id, task)
    return report_progress(task, args.quiet)


def sync_progress(status_dir: str, args: argparse.Namespace) -> int:
    with lock_task(status_dir, args.id):
        # The results may change while another writer holds the lock.
        try:
            path = os.path.realpath(os.path.expanduser(args.done_file))
            with open(path, encoding="utf-8", opener=open_regular_file) as file:
                results = json.load(file)
        except (OSError, ValueError) as error:
            print(f"cannot read done-file: {error}", file=sys.stderr)
            return 1

        if not isinstance(results, (dict, list)):
            print("done-file must be a JSON object or array", file=sys.stderr)
            return 1

        entries = results.values() if isinstance(results, dict) else results
        done = len(entries)
        if args.only_ok:
            done = sum(1 for entry in entries if isinstance(entry, dict) and entry.get("ok") is True)

        task = read_task(status_dir, args.id)
        task["label"] = args.label or task.get("label") or args.id
        task["total"] = args.total if args.total is not None else task.get("total", done)
        task["done"] = done
        if args.note is not None:
            task["note"] = args.note
        if args.unit:
            task["unit"] = args.unit
        save_progress(status_dir, args.id, task)
    return report_progress(task, args.quiet)


def remove_task(status_dir: str, task_id: str) -> int:
    try:
        with lock_task(status_dir, task_id):
            os.unlink(task_path(status_dir, task_id))
        print(f"removed {task_id}")
    except FileNotFoundError:
        print(f"no such task: {task_id}", file=sys.stderr)
        return 1
    return 0


def list_tasks(status_dir: str) -> int:
    if not os.path.isdir(status_dir):
        print("(no status dir)")
        return 0
    filenames = sorted(name for name in os.listdir(status_dir) if name.endswith(".json"))
    if not filenames:
        print("(empty)")
        return 0

    now = int(time.time())
    errors = 0
    for filename in filenames:
        task_id = filename.rsplit(".", 1)[0]
        try:
            task = read_task(status_dir, task_id)
            if not task:
                continue
            progress = format_progress(task)
        except (OSError, ValueError, OverflowError) as error:
            print(f"{filename}: {error}", file=sys.stderr)
            errors += 1
            continue
        age = now - int(task.get("updated", now))
        stale = age > 180 and task["done"] < task["total"]
        flag = " [stale]" if stale else ""
        print(f"{progress}{flag}  ({age}s ago)")
    return 1 if errors else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, OverflowError) as error:
        sys.exit(f"task_status.py: {error}")
