import hashlib
import io
import json
from pathlib import Path
import subprocess
import struct
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import native_evidence as evidence


class NativeStageTests(unittest.TestCase):
    def test_merge_parents_are_available_without_changed_blobs(self):
        with tempfile.TemporaryDirectory() as directory:
            def git(*args, data=None):
                return subprocess.check_output(['git', '-C', directory, *args],
                                               input=data).strip()

            git('init', '-q')
            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('config', 'commit.gpgsign', 'false')
            empty = git('mktree', data=b'')
            base = git('commit-tree', empty, '-m', 'base')
            blob = git('hash-object', '-w', '--stdin', data=b'task')
            tree = git('mktree', data=b'100644 blob ' + blob + b'\ttask\n')
            head = git('commit-tree', tree, '-p', base, '-m', 'head')
            merge = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'merge')
            oid = blob.decode()
            (Path(directory) / '.git' / 'objects' / oid[:2] / oid[2:]).unlink()
            with patch.object(evidence, 'git', git):
                self.assertEqual(evidence.commit_parents(merge),
                                 [base.decode(), head.decode()])

    def test_architecture_comes_from_the_addon_header(self):
        elf = b'\x7fELF\x02\x01\x01'.ljust(16, b'\0')
        mach = struct.pack('<IIII', 0xFEEDFACF, 0x0100000C, 0, 6).ljust(32, b'\0')
        pe = bytearray(128)
        pe[:2] = b'MZ'
        struct.pack_into('<I', pe, 60, 80)
        struct.pack_into('<4sH', pe, 80, b'PE\0\0', 0x8664)
        struct.pack_into('<HHH', pe, 100, 24, 0x2000, 0x20B)
        headers = {'linux-x64': (elf + struct.pack('<HH', 3, 62)).ljust(64, b'\0'),
                   'linux-arm64': (elf + struct.pack('<HH', 3, 183)).ljust(64, b'\0'),
                   'darwin-arm64': mach, 'win32-x64': pe}
        for actual, header in headers.items():
            for target in headers:
                with self.subTest(actual=actual, target=target):
                    if target == actual:
                        evidence.verify_addon_architecture(io.BytesIO(header), target, len(header))
                    else:
                        with self.assertRaisesRegex(ValueError, 'architecture_mismatch'):
                            evidence.verify_addon_architecture(io.BytesIO(header), target, len(header))
        for offset in (0, len(pe) - 25, 0xffffffff):
            struct.pack_into('<I', pe, 60, offset)
            with self.assertRaisesRegex(ValueError, 'architecture_mismatch'):
                evidence.verify_addon_architecture(io.BytesIO(pe), 'win32-x64', len(pe))

    def test_stage_bytes_match_the_exact_reviewed_contract(self):
        addon = 'native/savior.linux-x64-gnu.node'
        elf = b'\x7fELF\x02\x01\x01'.ljust(16, b'\0') + struct.pack('<HH', 3, 62)
        files = {addon: elf.ljust(64, b'\0'), 'native/index.d.ts': b'reviewed interface'}
        hashes = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
        stage = {'schema': 1, 'target': 'linux-x64', 'revision': 'a'*40, 'files': hashes}

        def archive(members):
            data = io.BytesIO()
            with zipfile.ZipFile(data, 'w') as output:
                for name, content in members.items():
                    output.writestr(name, content)
                output.writestr('stage.json', json.dumps(stage))
            return data

        actual = evidence.measure_stage(archive(files), 'linux-x64', 'a'*40, files['native/index.d.ts'])
        self.assertEqual(actual, {'bytes': len(files[addon]), 'sha256': hashes[addon]})
        for members, target, revision, declaration in (
                ({**files, addon: files[addon] + b'other'}, 'linux-x64', 'a'*40, files['native/index.d.ts']),
                (files, 'linux-arm64', 'a'*40, files['native/index.d.ts']),
                (files, 'linux-x64', 'b'*40, files['native/index.d.ts']),
                (files, 'linux-x64', 'a'*40, b'other interface')):
            with self.subTest(target=target, revision=revision), self.assertRaises(ValueError):
                evidence.measure_stage(archive(members), target, revision, declaration)

    def test_collector_identity_checks_both_reference_and_resolved_commit(self):
        name = 'example/savior/.github/workflows/native-stage.yml'
        sha = 'a' * 40
        for ref, short in [('refs/heads/main', 'main'), ('refs/tags/v1.0.0', 'v1.0.0')]:
            for suffix, recorded_ref in [(sha, None), (sha, ref), (short, ref), (ref, ref)]:
                item = {'path': name + '@' + suffix, 'sha': sha}
                if recorded_ref is not None:
                    item['ref'] = recorded_ref
                with self.subTest(item=item):
                    evidence.verify_collector([item], name, ref, sha)
            item = {'path': name + '@' + short, 'sha': sha, 'ref': ref}
            for changes in ({'sha': 'b'*40}, {'ref': 'refs/heads/other'}, {'ref': None},
                            {'path': name+'@other'}, {'path': 'someone/else.yml@'+short},
                            {'path': name+'@'+sha, 'ref': 'refs/heads/other'}):
                with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'collector_identity_mismatch'):
                    evidence.verify_collector([{**item, **changes}], name, ref, sha)

    def test_control_plane_binds_archive_to_repository_workflow_run_and_attempt(self):
        repo = 'example/savior'
        workflow = '.github/workflows/pr-validation.yml'
        env = dict(GITHUB_REPOSITORY=repo, GITHUB_REPOSITORY_ID='42', GITHUB_RUN_ID='10',
                   GITHUB_RUN_ATTEMPT='2', STAGE_ID='50', STAGE_TARGET='linux-arm64',
                   GITHUB_WORKFLOW_REF=f'{repo}/{workflow}@refs/heads/main', GITHUB_WORKFLOW_SHA='c'*40,
                   STAGE_SHA256='b'*64)
        run = {'repository': {'id': 42, 'full_name': repo}, 'id': 10, 'run_attempt': 2, 'path': workflow,
               'head_sha': 'c'*40, 'run_started_at': '2026-11-15T15:00:00Z', 'event': 'workflow_dispatch'}
        binding = dict(id=10, repository_id=42, head_repository_id=42, head_sha=run['head_sha'])
        artifact = dict(id=50, workflow_run=binding, expired=False, name='linux-arm64',
                        created_at='2026-11-15T15:05:00Z', digest='sha256:'+'b'*64)
        for path in (workflow, workflow+'@main', workflow+'@refs/heads/main', workflow+'@'+'c'*40):
            self.assertEqual(evidence.verify_producer({**run, 'path': path}, artifact, env), workflow)
        with self.assertRaisesRegex(ValueError, 'producer_mismatch'):
            evidence.verify_producer({**run, 'path': workflow+'@other'}, artifact, env)
        for change in ({'id': 51}, {'name': 'darwin-arm64'}, {'expired': True}, {'digest': 'sha256:'+'a'*64},
                       {'workflow_run': {**binding, 'head_repository_id': 43}},
                       {'workflow_run': {**binding, 'id': 11}}, {'created_at': '2026-11-14T15:00:00Z'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'producer_mismatch'):
                evidence.verify_producer(run, {**artifact, **change}, env)
        with self.assertRaisesRegex(ValueError, 'unexpected_native_workflow'):
            evidence.verify_producer(run, artifact, {**env, 'GITHUB_WORKFLOW_REF': f'{repo}/{workflow}@refs/heads/pr'})

        workflow = '.github/workflows/apple-rehearsal.yml'
        rehearsal = {**env, 'GITHUB_WORKFLOW_REF': f'{repo}/{workflow}@refs/heads/main',
                     'GITHUB_RUN_ATTEMPT': '1', 'STAGE_TARGET': 'darwin-arm64'}
        dispatch = {**run, 'path': workflow, 'run_attempt': 1}
        stage = {**artifact, 'name': 'darwin-arm64'}
        self.assertEqual(evidence.verify_producer(dispatch, stage, rehearsal), workflow)
        for changes in ({'event': 'push'}, {'run_attempt': 2}, {'head_sha': 'f'*40}):
            with self.assertRaisesRegex(ValueError, 'unexpected_native_workflow'):
                evidence.verify_producer({**dispatch, **changes}, stage, rehearsal)
        for changes in ({'GITHUB_WORKFLOW_REF': f'{repo}/{workflow}@refs/tags/v1'},
                        {'STAGE_HEAD': 'a'*40}, {'STAGE_TARGET': 'linux-arm64'}):
            with self.assertRaisesRegex(ValueError, 'unexpected_native_workflow'):
                evidence.verify_producer(dispatch, stage, {**rehearsal, **changes})

    def test_measured_versions_match_the_recipe(self):
        versions = {'rustc': 'rustc example\nrelease: 1.100.0', 'node': 'v26.13.1', 'node_api': '10'}
        rust = b'[toolchain]\nchannel = "1.100.0"'
        action = b'    node-version: 26.13.1\n'
        evidence.verify_toolchain(versions, rust, action)
        for changes in ({'rustc': 'rustc other'}, {'node': 'v25.0.0'}, {'node_api': '7'}):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'toolchain_mismatch'):
                evidence.verify_toolchain({**versions, **changes}, rust, action)

    def test_release_requires_each_protected_measurement_for_this_signing_run(self):
        original = dict(bytes=17, sha256='d'*64)
        build = dict(inputs=dict.fromkeys(evidence.PLATFORMS, original), revision='a'*40)
        env = dict(GITHUB_REPOSITORY='example/repo', GITHUB_REPOSITORY_ID='14', GITHUB_RUN_ID='50',
                   GITHUB_RUN_ATTEMPT='2', GITHUB_WORKFLOW_REF='example/repo/.github/workflows/release.yml@refs/tags/v1',
                   GITHUB_SHA=build['revision'])
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            sums = {}
            for target in evidence.PLATFORMS:
                record = dict(schema=1, repository=env['GITHUB_REPOSITORY'], repository_id=14,
                              revision=build['revision'], head=build['revision'], base=None, target=target,
                              run_id=50, attempt=2, addon=original, workflow_ref=env['GITHUB_WORKFLOW_REF'],
                              workflow_sha=env['GITHUB_SHA'])
                path = root/f'native-evidence-{target}-2'/'native-evidence.json'
                path.parent.mkdir()
                path.write_text(json.dumps(record))
                sums[target] = hashlib.sha256(path.read_bytes()).hexdigest()
            env['NATIVE_EVIDENCE_SHA256'] = json.dumps(sums)
            self.assertEqual(set(evidence.release_records(root, build, env)), set(evidence.PLATFORMS))
            with self.assertRaisesRegex(ValueError, 'qualification_mismatch'):
                evidence.release_records(root, build, {**env, 'GITHUB_RUN_ID': '51'})
            path.write_text('{}')
            with self.assertRaisesRegex(ValueError, 'qualification_changed'):
                evidence.release_records(root, build, env)
