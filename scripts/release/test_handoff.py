"""Offline contract tests for the S3 composite."""

import base64
from contextlib import chdir
import hashlib
import json
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import handoff as store


class HandoffTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.enterContext(chdir(root))
        self.env = dict(
            GITHUB_REPOSITORY='yourmoodai/savior',
            GITHUB_REPOSITORY_ID='42',
            GITHUB_SHA='a' * 40,
            GITHUB_REF='refs/heads/main',
            GITHUB_RUN_ID='3',
            GITHUB_RUN_ATTEMPT='2',
            GITHUB_OUTPUT=str(root / 'output'),
            HANDOFF_OPERATION='put',
            HANDOFF_NAME='release',
            HANDOFF_PATH='stage',
            HANDOFF_GROUP='',
            HANDOFF_DIGEST='',
        )
        self.objects = {}
        self.enterContext(patch.object(store, 'aws', side_effect=self.aws))

    def aws(self, command, *args):
        key = args[1]
        if command == 'put-object':
            self.assertEqual(args[4:6], ('--if-none-match', '*'))
            if key in self.objects:
                raise ValueError('collision')
            self.objects[key] = Path(args[3]).read_bytes(), args[-1]
        else:
            self.assertEqual(command, 'get-object')
            Path(args[-1]).write_bytes(self.objects[key][0])
        return dict(ChecksumSHA256=self.objects[key][1], ServerSideEncryption='aws:kms')

    def invoke(self, **options):
        with tempfile.TemporaryDirectory() as folder:
            store.transfer({**self.env, **options}, Path(folder))

    def test_write_once_exact_read_and_digest(self):
        Path('stage').mkdir()
        Path('stage/demo').write_text('abc')
        self.invoke()
        with self.assertRaisesRegex(ValueError, 'collision'):
            self.invoke()
        (key,) = self.objects
        content, encoded = self.objects[key]
        self.assertEqual(key, f'savior@42/handoff/v1/{"a" * 40}/3/2/release.zip')
        options = dict(HANDOFF_OPERATION='get', HANDOFF_PATH='out', SOURCE_ATTEMPT='2')
        with self.assertRaises(ValueError):
            self.invoke(**options, HANDOFF_DIGEST='b' * 64)
        with self.assertRaisesRegex(ValueError, 'invalid_producer_attempt'):
            self.invoke(**(options | {'SOURCE_ATTEMPT': ''}), HANDOFF_DIGEST=base64.b64decode(encoded).hex())
        self.objects[key] = content + b'changed', encoded
        with self.assertRaises(ValueError):
            self.invoke(**options, HANDOFF_DIGEST=base64.b64decode(encoded).hex())
        self.objects[key] = content, encoded
        self.invoke(**options, HANDOFF_DIGEST=base64.b64decode(encoded).hex())
        self.assertEqual(Path('out/demo').read_text(), 'abc')

    def test_retry_reads_only_the_retained_producers_digest_and_attempt(self):
        Path('stage').mkdir()
        for name in ('detector', 'release', 'development-release', 'compatibility-inventory'):
            with self.subTest(name=name):
                Path('stage/demo').write_text(name)
                self.invoke(HANDOFF_NAME=name)
                digest = hashlib.sha256(list(self.objects.values())[-1][0]).hexdigest()
                options = dict(HANDOFF_OPERATION='get', HANDOFF_NAME=name, HANDOFF_PATH='out/' + name,
                               GITHUB_RUN_ATTEMPT='3', SOURCE_ATTEMPT='2', HANDOFF_DIGEST=digest)
                for change in ({'HANDOFF_DIGEST': ''}, {'HANDOFF_DIGEST': '0' * 64},
                               {'SOURCE_ATTEMPT': '4'}, {'SOURCE_RUN': '9', 'HANDOFF_NAME': 'detector'},
                               {'HANDOFF_OPERATION': 'put'}, {'HANDOFF_OPERATION': 'stage'},
                               {'HANDOFF_NAME': 'apple-stapled-bundle'}, {'HANDOFF_GROUP': 'targets'}):
                    with self.assertRaises(ValueError):
                        self.invoke(**(options | change))
                self.invoke(**options)
                self.assertEqual(Path('out', name, 'demo').read_text(), name)

    def test_scheduled_compatibility_can_read_only_the_qualified_release(self):
        Path('stage').mkdir()
        Path('stage/demo').write_text('qualified')
        self.invoke()
        options = dict(GITHUB_RUN_ID='9', GITHUB_RUN_ATTEMPT='1', SOURCE_RUN='3', SOURCE_ATTEMPT='2',
                       HANDOFF_OPERATION='get', HANDOFF_PATH='out')
        for change in ({'HANDOFF_NAME': 'detector'}, {'SOURCE_ATTEMPT': ''}, {'GITHUB_REF': 'refs/tags/v1.0.0'}):
            with self.assertRaisesRegex(ValueError, 'cross_run_handoff_denied'):
                self.invoke(**(options | change))
        self.invoke(**options)
        self.assertEqual(Path('out/demo').read_text(), 'qualified')

    def test_qualification_reuses_only_measured_archives_in_same_run(self):
        Path('stage').mkdir()
        Path('stage/demo').write_text('sample')
        receipts = {}
        for index, name in enumerate(store.TARGETS):
            attempt = str(1 + index % 2)
            self.invoke(HANDOFF_NAME=name, GITHUB_RUN_ATTEMPT=attempt)
            data = self.objects[f'savior@42/handoff/v1/{"a"*40}/3/{attempt}/{name}.zip'][0]
            receipts[name] = attempt + ':' + hashlib.sha256(data).hexdigest()
        args = dict(HANDOFF_OPERATION='get', HANDOFF_GROUP='targets', HANDOFF_NAME='',
                    GITHUB_WORKFLOW_REF='yourmoodai/savior/.github/workflows/qualification.yml@refs/heads/main')
        self.invoke(**args, HANDOFF_DIGEST=json.dumps(receipts), HANDOFF_PATH='parts')
        for name in receipts:
            self.assertEqual((Path('parts') / name / 'demo').read_text(), 'sample')
        for invalid in ({}, receipts | {'darwin-arm64': '3:' + 'a'*64},
                        receipts | {'darwin-arm64': '1:' + 'a'*64}):
            with self.assertRaises(ValueError):
                self.invoke(**args, HANDOFF_DIGEST=json.dumps(invalid), HANDOFF_PATH='bad')
        args['GITHUB_WORKFLOW_REF'] = 'yourmoodai/savior/.github/workflows/release.yml@refs/tags/v1'
        with self.assertRaisesRegex(ValueError, 'unexpected_qualification_source'):
            self.invoke(**args, HANDOFF_DIGEST=json.dumps(receipts))

    def test_mixed_native_and_matrix_attempts_stop_before_signing(self):
        with patch.object(store, 'aws') as transfer:
            for operation, name, group in (('archive', 'darwin-arm64', ''), ('stage', 'linux-x64', ''),
                                           ('get', 'verified-windows-1', ''), ('get', '', 'assessments')):
                with self.assertRaisesRegex(ValueError, 'all producer jobs'):
                    self.invoke(HANDOFF_OPERATION=operation, HANDOFF_NAME=name, HANDOFF_GROUP=group,
                                HANDOFF_DIGEST='a' * 64, SOURCE_ATTEMPT='1')
            transfer.assert_not_called()
            transfer.side_effect = subprocess.CalledProcessError(254, 'aws', stderr=b'NoSuchKey')
            with self.assertRaisesRegex(ValueError, 'release rerun-all 3 2'):
                self.invoke(HANDOFF_OPERATION='get', HANDOFF_NAME='', HANDOFF_GROUP='targets',
                            GITHUB_WORKFLOW_REF='yourmoodai/savior/.github/workflows/qualification.yml@refs/heads/main')
            transfer.assert_called_once()

    def test_no_auth_and_unsafe_paths(self):
        with patch.object(store, 'aws', side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                self.invoke(HANDOFF_OPERATION='get', SOURCE_ATTEMPT='2', HANDOFF_DIGEST='a' * 64)
        for changes in (
            {'GITHUB_REF': 'refs/pull/12/merge'},
            {'GITHUB_REPOSITORY': 'other/savior'},
            {'SOURCE_RUN': '5'},
            {'HANDOFF_NAME': '../escape'},
            {'GITHUB_SHA': 'main'},
        ):
            with self.assertRaises(ValueError):
                self.invoke(**changes)
        for name in ('../out', '/absolute', 'a\\b', 'C:/x'):
            data = io.BytesIO()
            with zipfile.ZipFile(data, 'w') as z:
                z.writestr(name, b'rejected')
            with self.assertRaises(ValueError):
                store.unpack(data, Path('out'))

    def test_handoff_release_refs_follow_semver_and_exclude_beta(self):
        for tag in ('v1.0.0', 'v1.0.0-rc.1', 'v2.0.0-alpha.1+build.7', 'v0.2.0-dev.3'):
            with self.subTest(tag=tag):
                self.assertIn('/3/2/', store.prefix(self.env | {'GITHUB_REF': 'refs/tags/' + tag}))
        for tag in ('v1.0.0-beta.1', 'v1.0.0-dev.0', 'v1.0.0-rc.01', 'v01.0.0', 'v1.0.0/other', '1.0.0'):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, 'unsupported_handoff_ref'):
                store.prefix(self.env | {'GITHUB_REF': 'refs/tags/' + tag})

    def test_group_names_are_exact(self):
        for group in ('targets', 'acceptance', 'evidence'):
            names = store.objects({**self.env, 'HANDOFF_GROUP': group})
            self.assertEqual(len(set(names)), 4)
            self.assertFalse(any('*' in name for name in names))

    def test_stage_is_bound_to_the_independently_measured_archive(self):
        Path('stage').mkdir()
        Path('stage/app').write_text('original')
        self.invoke(HANDOFF_NAME='linux-x64')
        (key,) = self.objects
        content, encoded = self.objects[key]
        record = dict(
            schema=1,
            repository='yourmoodai/savior',
            repository_id=42,
            run_id=3,
            attempt=2,
            target='linux-x64',
            revision='a' * 40,
            archive={'sha256': base64.b64decode(encoded).hex()},
        )
        evidence = Path('record.json')
        evidence.write_text(json.dumps(record))
        options = dict(
            HANDOFF_OPERATION='stage',
            HANDOFF_PATH='out',
            HANDOFF_NAME='linux-x64',
            HANDOFF_DIGEST=store.checksum(evidence).hex(),
            HANDOFF_EVIDENCE=str(evidence),
        )
        data = content + b'changed'
        self.objects[key] = data, base64.b64encode(hashlib.sha256(data).digest()).decode()
        with self.assertRaises(ValueError):
            self.invoke(**options)
        self.objects[key] = content, encoded
        evidence.write_text(json.dumps(record | {'attempt': 1}))
        with self.assertRaises(ValueError):
            self.invoke(**options)
        with self.assertRaises(ValueError):
            self.invoke(**(options | {'HANDOFF_DIGEST': store.checksum(evidence).hex()}))
        self.assertFalse(Path('out').exists())
        evidence.write_text(json.dumps(record))
        self.invoke(**options)
        self.assertEqual(Path('out/app').read_text(), 'original')
