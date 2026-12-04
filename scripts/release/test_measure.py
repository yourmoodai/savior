import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from measure import record


class StageTimingTests(unittest.TestCase):
    def test_failed_command_keeps_its_status_and_does_not_record_its_arguments(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'times.jsonl'
            result = record('run', 'native_build', [sys.executable, '-c', 'raise SystemExit(7) # secret canary'], output)
            self.assertEqual(result, 7)
            row = json.loads(output.read_text())
            self.assertEqual(row['exit_code'], 7)
            self.assertGreaterEqual(row['seconds'], 0)
            self.assertNotIn('canary', output.read_text())

    def test_windows_npm_uses_the_command_shim(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch('sys.platform', 'win32'), patch('measure.subprocess.run') as run:
                run.return_value.returncode = 0
                record('run', 'npm_ci', ['npm', 'ci'], Path(directory) / 'times.jsonl')
                run.assert_called_once_with(['npm.cmd', 'ci'], check=False)

    def test_action_boundaries_measure_without_executing_a_command(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'times.jsonl'
            record('begin', 'rust_restore', [], output)
            record('end', 'rust_restore', [], output)
            rows = [json.loads(line) for line in output.read_text().splitlines()]
            self.assertGreaterEqual(rows[-1]['seconds'], 0)
            with self.assertRaises(ValueError):
                record('begin', 'rust_restore', ['unexpected'], output)
