"""Exercise the rehearsal handoff without Apple credentials or firewall changes."""
import base64
from contextlib import nullcontext
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import rehearse_apple as apple
from local import ROOT, Release, ReleaseError, read_json, write_json

SUBMISSION = '01234567-89ab-cdef-0123-456789abcdef'


class AppleRehearsalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name).resolve()
        self.private = self.directory/'private'
        self.private.mkdir()
        repo = 'example/savior'
        revision = 'c'*40
        ref = f'{repo}/.github/workflows/apple-rehearsal.yml@refs/heads/main'
        config = self.private/'config.json'
        write_json(config, {'schema': 1})
        release = Release(config, self.directory/'inputs', self.directory/'work')
        files = {name: b'fixture' for name in release.expected_files(apple.TARGET)}
        metadata = dict(schema=1, target=apple.TARGET, revision=revision,
                        version=read_json(ROOT/'package.json')['version'],
                        files={name: hashlib.sha256(data).hexdigest() for name, data in files.items()})
        stage = self.directory/'stage.zip'
        with zipfile.ZipFile(stage, 'w') as archive:
            for path, data in files.items():
                archive.writestr(path, data)
            archive.writestr('stage.json', json.dumps(metadata))
        record = dict(schema=1, target=apple.TARGET, revision=revision, head=revision, base=None,
                      repository=repo, repository_id=42, workflow_ref=ref, workflow_sha=revision,
                      run_id=12, attempt=1, addon=dict(bytes=7, sha256=hashlib.sha256(b'fixture').hexdigest()),
                      archive=dict(bytes=stage.stat().st_size, sha256=apple.digest(stage)))
        evidence = self.directory/'native-evidence.json'
        write_json(evidence, record)
        api = json.dumps(dict(issuer_id='fixture', key_id='fixture', private_key='private canary'))
        env = dict(GITHUB_REPOSITORY=repo, GITHUB_REPOSITORY_ID='42', GITHUB_SHA=revision,
                   GITHUB_WORKFLOW_REF=ref, GITHUB_RUN_ID='12', GITHUB_RUN_ATTEMPT='1',
                   GITHUB_STEP_SUMMARY=str(self.directory/'summary'), NATIVE_SHA256=apple.digest(evidence),
                   SAVIOR_APPLE_SHA256='a'*64, SAVIOR_NODE_APPLE_SHA256='b'*64,
                   SAVIOR_APPLE_API_BASE64=base64.b64encode(api.encode()).decode(),
                   SAVIOR_APPLE_PASSWORD_BASE64='cHJpdmF0ZQ==', SAVIOR_APPLE_P12_BASE64='cHJpdmF0ZQ==')
        self.enterContext(patch.dict(os.environ, env))
        self.certificate = self.enterContext(patch.object(Release, 'verify_apple_certificate'))
        self.enterContext(patch.object(Release, 'verify_apple_bundle'))
        self.command = self.enterContext(patch.object(Release, 'command', side_effect=self.tool))
        self.signing = self.directory/'signing.json'

    def tool(self, name, operation, *args, **kwargs):
        if operation == 'notary-log':
            checksum = apple.digest(self.directory/'work/notary.zip')
            return json.dumps(dict(jobId=SUBMISSION, status='Accepted', statusCode=0, sha256=checksum))
        if operation == 'staple':
            (args[0]/'Contents/CodeResources').write_bytes(b'ticket')
        return b''

    def test_bundle_and_offline_evidence_are_bound_to_the_signing_job(self):
        with patch.object(Release, 'submit', return_value=SUBMISSION) as submit:
            apple.sign(self.directory, self.private)
        submit.assert_called_once()
        self.assertEqual(read_json(self.signing)['submission'], SUBMISSION)
        self.assertNotIn('private', self.signing.read_text())
        os.environ['SIGNING_SHA256'] = apple.digest(self.signing)
        with patch.object(apple, 'macos_acceptance', return_value=nullcontext()) as gate, \
                patch.object(apple, 'run', return_value=b'darwin-arm64\n'):
            apple.verify(self.directory)
            gate.assert_called_once()
            report = read_json(self.directory/'acceptance.json')
            self.assertEqual(report['checks']['native_acceptance'], 'passed')
            with patch.dict(os.environ, GITHUB_RUN_ID='13'), self.assertRaisesRegex(ReleaseError, 'run_changed'):
                apple.verify(self.directory)
            (self.directory/'bundle.tar').write_bytes(b'changed')
            with self.assertRaisesRegex(ReleaseError, 'bundle_changed'):
                apple.verify(self.directory)
            self.signing.write_text('{}')
            with self.assertRaisesRegex(ReleaseError, 'evidence_changed'):
                apple.verify(self.directory)
            gate.assert_called_once()

    def test_missing_credentials_missing_identity_and_changed_archive_stop_signing(self):
        for key, error in [('SAVIOR_APPLE_P12_BASE64', 'missing_apple_p12'),
                           ('SAVIOR_APPLE_PASSWORD_BASE64', 'missing_apple_password'),
                           ('SAVIOR_APPLE_API_BASE64', 'missing_apple_api'),
                           ('SAVIOR_APPLE_SHA256', 'missing_expected_identity'),
                           ('GITHUB_RUN_ATTEMPT', 'unexpected_apple_rehearsal')]:
            with self.subTest(key=key), patch.dict(os.environ, {key: ''}), self.assertRaisesRegex(ReleaseError, error):
                apple.sign(self.directory, self.private)
        with (self.directory/'stage.zip').open('ab') as stage:
            stage.write(b'changed')
        with self.assertRaisesRegex(ReleaseError, 'archive_changed'):
            apple.sign(self.directory, self.private)
        self.certificate.assert_not_called()
        self.command.assert_not_called()

    def test_wrong_developer_id_stops_before_signing_or_submission(self):
        self.certificate.side_effect = ReleaseError('apple_signer_mismatch')
        with patch.object(Release, 'submit') as submit, self.assertRaisesRegex(ReleaseError, 'apple_signer_mismatch'):
            apple.sign(self.directory, self.private)
        submit.assert_not_called()
        self.command.assert_not_called()

    def test_acceptance_of_another_payload_is_rejected_before_stapling(self):
        def different_payload(*args, **kwargs):
            if args[1] == 'notary-log':
                return json.dumps(dict(jobId=SUBMISSION, status='Accepted', statusCode=0, sha256='0'*64))
            return self.tool(*args, **kwargs)
        self.command.side_effect = different_payload
        with patch.object(Release, 'submit', return_value=SUBMISSION), self.assertRaisesRegex(ReleaseError, 'not_accepted'):
            apple.sign(self.directory, self.private)
        self.assertNotIn('staple', [call.args[1] for call in self.command.call_args_list])
        self.assertFalse((self.directory/'bundle.tar').exists())

    def test_submission_timeout_retains_only_public_evidence_and_blocks_retry(self):
        timeout = subprocess.TimeoutExpired('tool', 600, stderr=f'created submission ID: {SUBMISSION}\nprivate url'.encode())
        with patch('local.subprocess.run', side_effect=timeout) as submit:
            with self.assertRaisesRegex(ReleaseError, 'submission_unknown'):
                apple.sign(self.directory, self.private)
            with self.assertRaisesRegex(ReleaseError, 'already_started'):
                apple.sign(self.directory, self.private)
            submit.assert_called_once()
        report = read_json(self.signing)
        self.assertTrue(report['submission_unknown'])
        self.assertEqual(report['submission'], SUBMISSION)
        self.assertEqual(report['payload_sha256'], apple.digest(self.directory/'work/notary.zip'))
        self.assertNotIn('private', self.signing.read_text())

    def test_missing_ticket_cannot_reach_native_acceptance(self):
        self.command.side_effect = lambda *args, **kw: b'' if args[1] == 'staple' else self.tool(*args, **kw)
        with patch.object(Release, 'submit', return_value=SUBMISSION), self.assertRaisesRegex(ReleaseError, 'ticket_missing'):
            apple.sign(self.directory, self.private)
        self.assertFalse((self.directory/'bundle.tar').exists())
