#!/usr/bin/env python3
"""task_status.py — generic task-progress writer (companion to the pi-taskwatcher Pi extension)

Design: any background job (transcription, downloads, batch conversion, …)
calls this script periodically and the Pi TUI footer shows live progress
chips. No extension code changes required.

Subcommands
-----------
  set     write / update progress
  bump    done += N (the common case: call once per completed unit)
  done    mark complete (done = total)
  sync    count progress from a done-file
  rm      remove the status (task finished / abandoned)
  ls      list all statuses

Examples
--------
  # after each audio file is transcribed:
  task_status.py bump --id asr-batch --label "Transcribe" --total 153

  # with a note:
  task_status.py set --id asr --label "Transcribe" --done 16 --total 153 --note "RTF 0.06 3.4h left"

  # count from a done-file (JSON object or array):
  task_status.py sync --id asr --label "Transcribe" --total 153 --done-file out/_done.json

  # finish:
  task_status.py done --id asr

Status file format (~/.pi/agent/status/<id>.json):
  {"id","label","done","total","note","updated"}
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager, suppress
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


def main() -> int:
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
    # Opening a pipe must not stall other tasks while the directory is locked.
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
def lock_status_dir(status_dir: str):
    os.makedirs(status_dir, exist_ok=True)
    # The JSON file is replaced on each write. Lock a stable file instead.
    lock_path = os.path.join(status_dir, ".task_status.lock")
    with open(lock_path, "a+b", opener=open_regular_file) as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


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
        os.replace(file.name, path)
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
    with lock_status_dir(status_dir):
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
    with lock_status_dir(status_dir):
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
        task["done"] = task.get("done", 0) + args.by
        if args.note is not None:
            task["note"] = args.note
        if args.unit:
            task["unit"] = args.unit
        if args.owner and not task.get("owner"):
            task["owner"] = args.owner
        save_progress(status_dir, args.id, task)
    return report_progress(task, args.quiet)


def mark_complete(status_dir: str, args: argparse.Namespace) -> int:
    with lock_status_dir(status_dir):
        task = read_task(status_dir, args.id)
        if not task:
            print(f"no such task: {args.id}", file=sys.stderr)
            return 1
        task["done"] = task["total"]
        if args.note is not None:
            task["note"] = args.note
        if args.owner and not task.get("owner"):
            task["owner"] = args.owner
        save_progress(status_dir, args.id, task)
    return report_progress(task, args.quiet)


def sync_progress(status_dir: str, args: argparse.Namespace) -> int:
    try:
        with open(os.path.expanduser(args.done_file), encoding="utf-8") as file:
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

    with lock_status_dir(status_dir):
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
        with lock_status_dir(status_dir):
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
