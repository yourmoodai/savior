import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import tarfile
import unittest
from unittest.mock import patch


import scripts.security_audit as audit
import scripts.security_install as installer


class SecurityAuditTests(unittest.TestCase):
    def test_scanner_checksum_is_verified_before_installation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'scripts').mkdir()
            archive = io.BytesIO()
            with tarfile.open(fileobj=archive, mode='w:gz') as bundle:
                info = tarfile.TarInfo('release/cargo-audit')
                info.size = 9
                bundle.addfile(info, io.BytesIO(b'synthetic'))
            payload = archive.getvalue()
            asset = {'url': 'https://example.invalid/scanner', 'sha256': '0' * 64,
                     'member': 'release/cargo-audit'}
            lock = {'cargo-audit': {'assets': {'Linux-x86_64': asset}}}
            path = root / 'scripts/security-tools.lock.json'
            path.write_text(json.dumps(lock))
            def download(url, destination):
                Path(destination).write_bytes(payload)
            with patch.object(installer, 'ROOT', root), \
                    patch.object(installer.platform, 'system', return_value='Linux'), \
                    patch.object(installer.platform, 'machine', return_value='x86_64'), \
                    patch.object(installer.urllib.request, 'urlretrieve', side_effect=download):
                with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
                    installer.install('cargo-audit')
                binary = root / '.cache/security/bin/cargo-audit'
                self.assertFalse(binary.exists())
                asset['sha256'] = hashlib.sha256(payload).hexdigest()
                path.write_text(json.dumps(lock))
                installer.install('cargo-audit')
                self.assertEqual(binary.read_bytes(), b'synthetic')

    def test_container_scanner_assets_support_local_and_ci_installation(self):
        lock = json.loads((installer.ROOT / 'scripts/security-tools.lock.json').read_text())
        for target in ('Darwin-arm64', 'Linux-x86_64'):
            self.assertEqual(lock['trivy']['assets'][target]['member'], 'trivy')

    def test_npm_rejects_low_severity_and_service_errors(self):
        clean = {'metadata': {'vulnerabilities': {'total': 0}}, 'vulnerabilities': {}}
        self.assertTrue(audit.validate_report('npm', clean))
        vulnerable = {'metadata': {'vulnerabilities': {'total': 1}},
                      'vulnerabilities': {'synthetic': {'severity': 'low'}}}
        self.assertFalse(audit.validate_report('npm', vulnerable))
        self.assertFalse(audit.validate_report('npm', {**clean, 'error': {'code': 'EAUDIT'}}))

    def test_rust_unsoundness_blocks_and_maintenance_remains_visible(self):
        clean = {'vulnerabilities': {'count': 0, 'list': []},
                 'settings': {'ignore': [], 'severity': None, 'target_arch': [], 'target_os': []}}
        self.assertTrue(audit.validate_report('rust', clean))
        self.assertFalse(audit.validate_report('rust', {**clean, 'warnings': {'unsound': [{}]}}))
        self.assertTrue(audit.validate_report('rust', {**clean, 'warnings': {'unmaintained': [{}]}}))
        for field, value in [('ignore', ['RUSTSEC-2026-0459']), ('severity', 'high'),
                             ('target_arch', ['x86_64']), ('target_os', ['linux'])]:
            with self.subTest(field=field):
                report = {**clean, 'settings': {**clean['settings'], field: value}}
                self.assertFalse(audit.validate_report('rust', report))

    def test_python_rejects_skipped_or_vulnerable_dependencies(self):
        self.assertTrue(audit.validate_report('python', {'dependencies': [{'vulns': []}]}))
        for dependency in [{'vulns': [{'id': 'synthetic'}]}, {'skip_reason': 'unavailable'}]:
            self.assertFalse(audit.validate_report('python', {'dependencies': [dependency]}))
        self.assertFalse(audit.validate_report('python', {'dependencies': []}))

    def test_trivy_requires_every_lockfile_and_rejects_findings(self):
        results = [
            {'Target': path, 'Type': kind, 'Packages': [{'Name': 'synthetic', 'Version': '1'}]}
            for path, kind in audit.LOCKFILES.items()
        ]
        report = {'ArtifactType': 'filesystem', 'Results': results}
        self.assertTrue(audit.validate_report('lockfiles', report))
        for index in range(len(results)):
            partial = results[:index] + results[index + 1:]
            self.assertFalse(audit.validate_report('lockfiles', {**report, 'Results': partial}))
        for change in [{'Packages': []}, {'Type': 'unknown'},
                       {'Vulnerabilities': [{'Severity': 'LOW', 'FixedVersion': ''}]}]:
            changed = [{**results[0], **change}, *results[1:]]
            self.assertFalse(audit.validate_report('lockfiles', {**report, 'Results': changed}))

    def test_container_job_runs_both_trivy_scans_even_after_a_finding(self):
        with patch('sys.argv', ['security-audit.py', 'container']), \
                patch.object(audit, 'run_audit', side_effect=[False, True]) as run:
            with self.assertRaises(SystemExit) as exit_status:
                audit.main()
        self.assertEqual(exit_status.exception.code, 1)
        self.assertEqual([call.args[2][:2] for call in run.call_args_list],
                         [['trivy', 'fs'], ['trivy', 'image']])

    def test_container_includes_unfixed_vulnerabilities(self):
        report = {'Metadata': {'ImageID': 'synthetic'}, 'Results': []}
        self.assertTrue(audit.validate_report('container', report))
        report['Results'] = [{'Vulnerabilities': [{'VulnerabilityID': 'synthetic', 'FixedVersion': ''}]}]
        self.assertFalse(audit.validate_report('container', report))

    def test_scanner_failure_or_malformed_output_cannot_pass(self):
        clean = json.dumps({'metadata': {'vulnerabilities': {'total': 0}}, 'vulnerabilities': {}})
        with tempfile.TemporaryDirectory() as temporary, patch.object(audit, 'REPORTS', Path(temporary)):
            for code, output in [(2, clean), (0, '{}'), (0, 'not json'), (0, 'null')]:
                result = subprocess.CompletedProcess(['synthetic'], code, output, 'diagnostic')
                with patch.object(audit.subprocess, 'run', return_value=result):
                    self.assertFalse(audit.run_audit('synthetic', 'npm', ['synthetic']))
                self.assertEqual((Path(temporary) / 'synthetic.json').read_text(), output)


if __name__ == '__main__':
    unittest.main()
