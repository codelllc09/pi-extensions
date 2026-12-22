"""Exercise the shipped CLI against private status files."""
import json
import multiprocessing
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import task_status


def slow_bump(status_dir, start):
    read_task = task_status.read_task

    def slow_read(*args):
        task = read_task(*args)
        time.sleep(0.1)  # Give the other writer time to read the same value if unlocked.
        return task

    with patch.object(task_status, "read_task", slow_read):
        sys.argv = ["task_status.py", "--status-dir", status_dir, "bump", "--id", "a", "-q"]
        start.wait(timeout=5)
        sys.exit(task_status.main())


class TaskStatusTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.status = self.root / "status"
        self.status.mkdir()
        self.task = self.status / "a.json"

    def cli(self, *args, success=True):
        result = subprocess.run(
            [sys.executable, "-B", SCRIPTS / "task_status.py", *args],
            env={**os.environ, "PI_TASK_STATUS_DIR": str(self.status)},
            capture_output=True, text=True, encoding="utf-8", timeout=5,
        )
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertTrue(result.stderr.strip())
            self.assertNotIn("Traceback", result.stderr)
        return result

    def test_windows_replacement_conflict(self):
        self.task.write_text('{"done":1,"total":4}', encoding="utf-8")
        replace = os.replace
        attempts = 0

        def busy_once(source, target):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                error = PermissionError("busy")
                error.winerror = 5
                raise error
            replace(source, target)

        with patch.object(os, "replace", busy_once), task_status.lock_task(str(self.status), "a"):
            task = {"done": 2, "total": 4}
            if sys.platform == "win32":
                task_status.save_progress(str(self.status), "a", task)
            else:
                with self.assertRaises(PermissionError):
                    task_status.save_progress(str(self.status), "a", task)
        expected = 2 if sys.platform == "win32" else 1
        self.assertEqual(attempts, expected)
        self.assertEqual(json.loads(self.task.read_text(encoding="utf-8"))["done"], expected)
        self.assertEqual(list(self.status.iterdir()), [self.task])

    def test_id_is_a_single_safe_filename(self):
        outside = self.root / "other.json"
        outside.write_text('{"done":1,"total":2}')
        for command in ("set", "rm"):
            for task_id in ("../other", str(self.root / "other"), ".hidden", "a" * 65, ""):
                with self.subTest(command=command, task_id=task_id):
                    result = self.cli(command, "--id", task_id, success=False)
                    self.assertIn("--id", result.stderr)
                    self.assertEqual(outside.read_text(), '{"done":1,"total":2}')
        self.cli("set", "--id", "a.b-_" + "x" * 59)

    def test_invalid_state_is_never_replaced(self):
        results = self.root / "results.json"
        results.write_text("[]")
        for contents in ('{"owner":"first",', "[]", '{"done":"bad","total":2}'):
            for args in (["set"], ["bump", "--total", "4"], ["done"], ["sync", "--done-file", results]):
                with self.subTest(contents=contents, args=args):
                    self.task.write_text(contents)
                    result = self.cli(*args, "--id", "a", success=False)
                    self.assertIn("a.json", result.stderr)
                    self.assertEqual(self.task.read_text(), contents)

    def test_list_reports_bad_files_and_keeps_valid_tasks_visible(self):
        self.cli("set", "--id", "b", "--total", "4")
        for contents in ("{", '{"done":1e307,"total":1}', '{"done":2,"total":3,"updated":"bad"}'):
            with self.subTest(contents=contents):
                self.task.write_text(contents)
                result = self.cli("ls", success=False)
                self.assertIn("a.json", result.stderr)
                self.assertIn("b 0/4", result.stdout)

    @unittest.skipUnless(hasattr(os, "mkfifo"), "requires a named pipe")
    def test_named_pipe_cannot_block_updates(self):
        os.mkfifo(self.task)
        result = self.cli("bump", "--id", "a", success=False)
        self.assertIn("a.json", result.stderr)
        self.assertTrue(self.task.is_fifo())
        result = self.cli("sync", "--id", "b", "--done-file", self.task, success=False)
        self.assertIn("done-file", result.stderr)
        self.assertFalse((self.status / ".task-b.lock").exists())
        self.cli("set", "--id", "b", "--total", "4")

    @unittest.skipIf(os.name == "nt", "creating symlinks may require privileges")
    def test_status_symlink_is_not_followed(self):
        target = self.root / "other.json"
        target.write_text('{"done":3,"total":5}')
        self.task.symlink_to(target)
        self.cli("set", "--id", "a", "--done", "4", success=False)
        self.assertTrue(self.task.is_symlink())
        self.assertEqual(target.read_text(), '{"done":3,"total":5}')

    def test_unicode_output_ignores_legacy_stdout_encoding(self):
        script = [sys.executable, "-B", str(SCRIPTS / "task_status.py")]
        for encoding in ("gbk", "cp1252"):
            with self.subTest(encoding=encoding):
                task_id = f"a-{encoding}"
                env = {**os.environ, "PI_TASK_STATUS_DIR": str(self.status), "PYTHONIOENCODING": encoding}
                set_result = subprocess.run(
                    [*script, "set", "--id", task_id, "--label", "进度", "--total", "1"],
                    env=env, capture_output=True, timeout=5,
                )
                self.assertEqual(set_result.returncode, 0, set_result.stderr.decode("utf-8", "replace"))
                self.assertIn("◆ 进度 0/1", set_result.stdout.decode("utf-8"))
                done_result = subprocess.run(
                    [*script, "done", "--id", task_id],
                    env=env, capture_output=True, timeout=5,
                )
                self.assertEqual(done_result.returncode, 0, done_result.stderr.decode("utf-8", "replace"))
                self.assertIn("✓ 进度 1/1", done_result.stdout.decode("utf-8"))
                ls_result = subprocess.run([*script, "ls"], env=env, capture_output=True, timeout=5)
                self.assertEqual(ls_result.returncode, 0, ls_result.stderr.decode("utf-8", "replace"))
                self.assertIn("✓ 进度 1/1", ls_result.stdout.decode("utf-8"))

    def test_fractional_progress_from_external_writer(self):
        self.task.write_text('{"done":1.5,"total":2.5}')
        self.cli("bump", "--id", "a", "--by", "0")
        self.assertEqual(json.loads(self.task.read_text())["done"], 1.5)
        self.cli("done", "--id", "a")
        self.assertEqual(json.loads(self.task.read_text())["done"], 2.5)

    def test_zero_increment_preserves_other_fields(self):
        self.task.write_text('{"done":3,"total":5,"owner":"first","extra":42}')
        self.cli("bump", "--id", "a", "--by", "0")
        task = json.loads(self.task.read_text())
        self.assertEqual((task["done"], task["owner"], task["extra"]), (3, "first", 42))

    def test_late_bumps_stop_at_the_known_total(self):
        self.cli("bump", "--id", "a", "--total", "0", "--by", "3")
        self.assertEqual(json.loads(self.task.read_text())["done"], 3)
        self.cli("bump", "--id", "a", "--total", "4", "--by", "2")
        self.assertEqual(json.loads(self.task.read_text())["done"], 4)
        self.cli("bump", "--id", "a")
        self.assertEqual(json.loads(self.task.read_text())["done"], 4)
        self.task.write_text('{"done":7,"total":5}')
        for step in ("0", "1"):
            self.cli("bump", "--id", "a", "--by", step)
            self.assertEqual(json.loads(self.task.read_text())["done"], 7)

    def test_done_preserves_unknown_and_excess_counts(self):
        for done, total, expected in [(11, 0, 11), (7, 5, 5)]:
            with self.subTest(done=done, total=total):
                self.cli("set", "--id", "a", "--done", str(done), "--total", str(total))
                self.cli("done", "--id", "a")
                task = json.loads(self.task.read_text())
                self.assertEqual((task["done"], task["total"]), (done, expected))

    def test_done_needs_a_count_or_total(self):
        self.cli("set", "--id", "a")
        original = self.task.read_text()
        self.cli("done", "--id", "a", success=False)
        self.assertEqual(self.task.read_text(), original)
        self.cli("done", "--id", "a", "--total", "4")
        task = json.loads(self.task.read_text())
        self.assertEqual((task["done"], task["total"]), (4, 4))

    def test_done_updates_the_label_only_when_supplied(self):
        self.cli("set", "--id", "a", "--label", "Original", "--owner", "A", "--total", "4")
        self.assertIn("Renamed 4/4", self.cli("done", "--id", "a", "--label", "Renamed").stdout)
        self.cli("done", "--id", "a")
        task = json.loads(self.task.read_text())
        self.assertEqual((task["label"], task["owner"]), ("Renamed", "A"))

    def test_only_ok_counts_boolean_true_in_objects_and_arrays(self):
        entries = [{"ok": True}, {"ok": False}, {"ok": "false"}, {"ok": 1}, {}, None]
        results = self.root / "results.json"
        for data in (entries, dict(enumerate(entries))):
            results.write_text(json.dumps(data))
            args = ["sync", "--id", "a", "--done-file", results]
            self.cli(*args)
            self.assertEqual(json.loads(self.task.read_text())["done"], len(entries))
            self.cli(*args, "--only-ok")
            self.assertEqual(json.loads(self.task.read_text())["done"], 1)

    def test_overlapping_bumps_both_count(self):
        self.task.write_text('{"done":3,"total":20}')
        context = multiprocessing.get_context("spawn")
        start = context.Barrier(2)
        writers = [context.Process(target=slow_bump, args=(str(self.status), start)) for _ in range(2)]
        for writer in writers:
            writer.start()
        for writer in writers:
            writer.join(timeout=10)
            if writer.is_alive():
                writer.kill()
                writer.join()
        self.assertEqual([writer.exitcode for writer in writers], [0, 0])
        self.assertEqual(json.loads(self.task.read_text())["done"], 5)

    def test_all_mutations_wait_for_the_plugin_before_reading(self):
        results = self.root / "results.json"
        lock = self.status / ".task-a.lock"
        marker = lock / f"writer-{os.getpid()}"

        def finish_plugin_write(_delay):
            results.write_text("[1, 2]")
            self.task.write_text('{"done":4,"total":9,"owner":"A"}')
            marker.unlink()
            lock.rmdir()

        for command, count in (("set", 4), ("bump", 5), ("done", 9), ("sync", 2), ("rm", None)):
            with self.subTest(command=command):
                results.write_text("[1]")
                self.task.write_text('{"done":1,"total":5}')
                lock.mkdir()
                marker.touch()
                args = ["task_status.py", "--status-dir", str(self.status), command, "--id", "a"]
                if command == "sync":
                    args.extend(["--done-file", str(results)])
                with patch.object(sys, "argv", args), patch.object(time, "sleep", finish_plugin_write):
                    self.assertEqual(task_status.main(), 0)
                if command == "rm":
                    self.assertFalse(self.task.exists())
                else:
                    task = json.loads(self.task.read_text())
                    self.assertEqual((task["done"], task["owner"]), (count, "A"))
                self.assertFalse(lock.exists())

    def test_busy_task_does_not_block_other_ids(self):
        self.task.write_text('{"done":1,"total":5}')
        lock = self.status / ".task-a.lock"
        lock.mkdir()
        marker = lock / f"writer-{os.getpid()}"
        marker.touch()
        self.cli("set", "--id", "b", "--total", "4")
        result = self.cli("bump", "--id", "a", success=False)
        self.assertIn("busy", result.stderr)
        self.assertTrue(marker.exists())
        self.assertEqual(json.loads(self.task.read_text())["done"], 1)
        self.assertFalse(list(self.status.glob(".task-lock-*")))

    def test_cli_recovers_an_abandoned_lock(self):
        with subprocess.Popen([sys.executable, "-B", "-c", "pass"]) as child:
            child.wait(timeout=5)
        lock = self.status / ".task-a.lock"
        lock.mkdir()
        (lock / f"writer-{child.pid}").touch()
        self.cli("bump", "--id", "a", "--total", "4")
        self.assertEqual(json.loads(self.task.read_text())["done"], 1)
        self.assertEqual(list(self.status.iterdir()), [self.task])


if __name__ == "__main__":
    unittest.main()
