import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class CompatibilityScopeTests(unittest.TestCase):
    def test_inventory_must_match_the_event_that_called_qualification(self):
        script = Path(__file__).with_name('compatibility-ci.py').resolve()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inventory = root / '.cache/compatibility/inventory.json'
            inventory.parent.mkdir(parents=True)
            event = root / 'event.json'
            for name, inputs, latest in [
                    ('pull_request_target', {}, True), ('pull_request', {}, True),
                    ('workflow_dispatch', {'pr_number': '43'}, True), ('workflow_dispatch', {}, False),
                    ('schedule', {}, False), ('push', {}, False)]:
                event.write_text(json.dumps({'inputs': inputs}))
                env = {**os.environ, 'GITHUB_EVENT_NAME': name, 'GITHUB_EVENT_PATH': str(event)}
                for selection in [{}, {'selection': 'latest'}]:
                    with self.subTest(event=name, inputs=inputs, selection=selection):
                        inventory.write_text(json.dumps(selection))
                        result = subprocess.run([sys.executable, script, 'report'], cwd=root, env=env,
                                                capture_output=True, text=True, timeout=10)
                        self.assertEqual(result.returncode, 1)
                        message = ('exactly one candidate archive required' if bool(selection) == latest
                                   else 'compatibility inventory does not match workflow scope')
                        self.assertEqual(result.stderr.strip(), message)
