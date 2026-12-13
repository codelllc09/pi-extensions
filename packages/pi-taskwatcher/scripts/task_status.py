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

  # count from a done-file (JSON dict; dict values may carry an ok flag):
  task_status.py sync --id asr --label "Transcribe" --total 153 --done-file out/_done.json

  # finish:
  task_status.py done --id asr

Status file format (~/.pi/agent/status/<id>.json):
  {"id","label","done","total","note","updated"}
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time


def add_progress_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--id", required=True, help="unique task id (file name)")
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
    sync_parser.add_argument("--only-ok", action="store_true", help="count only entries whose value is {ok:true}")

    remove_parser = commands.add_parser("rm", help="remove the status")
    remove_parser.add_argument("--id", required=True)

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


def read_task(status_dir: str, task_id: str) -> dict:
    try:
        with open(task_path(status_dir, task_id), encoding="utf-8") as file:
            return json.load(file)
    except Exception:
        return {}


def save_progress(status_dir: str, args: argparse.Namespace, task: dict) -> None:
    os.makedirs(status_dir, exist_ok=True)
    task["id"] = args.id
    task["updated"] = int(time.time())
    path = task_path(status_dir, args.id)
    temp_path = path + ".tmp"
    with open(temp_path, "w", encoding="utf-8") as file:
        json.dump(task, file, ensure_ascii=False)
    os.replace(temp_path, path)  # Atomic replace: readers never see partial JSON.
    if not args.quiet:
        print(format_progress(task))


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
    save_progress(status_dir, args, task)
    return 0


def increment_progress(status_dir: str, args: argparse.Namespace) -> int:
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
    task["done"] = int(task.get("done", 0)) + (args.by or 1)
    if args.note is not None:
        task["note"] = args.note
    if args.unit:
        task["unit"] = args.unit
    if args.owner and not task.get("owner"):
        task["owner"] = args.owner
    save_progress(status_dir, args, task)
    return 0


def mark_complete(status_dir: str, args: argparse.Namespace) -> int:
    task = read_task(status_dir, args.id)
    if not task:
        print(f"no such task: {args.id}", file=sys.stderr)
        return 1
    task["done"] = int(task.get("total", 0))
    if args.note is not None:
        task["note"] = args.note
    if args.owner and not task.get("owner"):
        task["owner"] = args.owner
    save_progress(status_dir, args, task)
    return 0


def sync_progress(status_dir: str, args: argparse.Namespace) -> int:
    try:
        with open(os.path.expanduser(args.done_file), encoding="utf-8") as file:
            results = json.load(file)
    except Exception as error:
        print(f"cannot read done-file: {error}", file=sys.stderr)
        return 1

    if isinstance(results, dict) and args.only_ok:
        done = sum(1 for result in results.values() if isinstance(result, dict) and result.get("ok"))
    elif isinstance(results, (dict, list)):
        done = len(results)
    else:
        print("done-file must be a JSON object or array", file=sys.stderr)
        return 1

    task = read_task(status_dir, args.id)
    task["label"] = args.label or task.get("label") or args.id
    task["total"] = args.total if args.total is not None else task.get("total", done)
    task["done"] = done
    if args.note is not None:
        task["note"] = args.note
    if args.unit:
        task["unit"] = args.unit
    save_progress(status_dir, args, task)
    return 0


def remove_task(status_dir: str, task_id: str) -> int:
    try:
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
    for filename in filenames:
        task_id = filename.rsplit(".", 1)[0]
        task = read_task(status_dir, task_id)
        if not task:
            continue
        age = now - int(task.get("updated", now))
        stale = age > 180 and task.get("done", 0) < task.get("total", 0)
        flag = " [stale]" if stale else ""
        print(f"{format_progress(task)}{flag}  ({age}s ago)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
