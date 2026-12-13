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
            capture_output=True, text=True, timeout=5,
        )
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertTrue(result.stderr.strip())
            self.assertNotIn("Traceback", result.stderr)
        return result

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
        self.cli("set", "--id", "b", "--total", "4")

    @unittest.skipIf(os.name == "nt", "creating symlinks may require privileges")
    def test_status_symlink_is_not_followed(self):
        target = self.root / "other.json"
        target.write_text('{"done":3,"total":5}')
        self.task.symlink_to(target)
        self.cli("set", "--id", "a", "--done", "4", success=False)
        self.assertTrue(self.task.is_symlink())
        self.assertEqual(target.read_text(), '{"done":3,"total":5}')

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


if __name__ == "__main__":
    unittest.main()
