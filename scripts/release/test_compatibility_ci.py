import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


class CompatibilityScopeTests(unittest.TestCase):
    def test_qualified_package_uses_the_successful_producer_attempt(self):
        package_attempt = runpy.run_path(str(Path(__file__).with_name('compatibility-ci.py')))['package_attempt']
        run = dict(id=42, head_sha='a' * 40, run_attempt=3)
        job = dict(name='package', run_id=42, head_sha=run['head_sha'], run_attempt=1, conclusion='success')
        with patch.object(subprocess, 'check_output') as api:
            api.return_value = json.dumps([{'jobs': []}, {'jobs': [job]}])
            self.assertEqual(package_attempt('yourmoodai/savior', run), '1')
            for jobs in ([], [job, job], [job | {'conclusion': 'failure'}], [job | {'run_id': 8}],
                         [job | {'run_attempt': 4}], [job | {'head_sha': 'b' * 40}]):
                api.return_value = json.dumps([{'jobs': jobs}])
                with self.assertRaises(SystemExit):
                    package_attempt('yourmoodai/savior', run)

    def test_inventory_must_match_the_event_that_called_qualification(self):
        script = Path(__file__).with_name('compatibility-ci.py').resolve()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            inventory = root / '.cache/compatibility/inventory.json'
            inventory.parent.mkdir(parents=True)
            event = root / 'event.json'
            for name, payload, latest in [
                    ('pull_request_target', {}, True), ('pull_request', {}, True),
                    ('workflow_dispatch', {'inputs': {'pr_number': '43'}}, True),
                    ('workflow_dispatch', {}, False), ('workflow_dispatch', {'inputs': {}}, False),
                    ('workflow_dispatch', {'inputs': None}, False),
                    ('schedule', {}, False), ('push', {}, False)]:
                event.write_text(json.dumps(payload))
                env = {**os.environ, 'GITHUB_EVENT_NAME': name, 'GITHUB_EVENT_PATH': str(event)}
                for selection in [{}, {'selection': 'latest'}]:
                    with self.subTest(event=name, payload=payload, selection=selection):
                        inventory.write_text(json.dumps(selection))
                        result = subprocess.run([sys.executable, script, 'report'], cwd=root, env=env,
                                                capture_output=True, text=True, timeout=10)
                        self.assertEqual(result.returncode, 1)
                        message = ('exactly one candidate archive required' if bool(selection) == latest
                                   else 'compatibility inventory does not match workflow scope')
                        self.assertEqual(result.stderr.strip(), message)
