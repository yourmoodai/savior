"""Local rehearsal tests never need signing identities or network access."""

import base64
import datetime
import json
import plistlib
import zipfile
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import beta
from local import ReleaseError
from version_gate import beta_version, parse_version


class BetaTests(unittest.TestCase):
    def test_versions(self):
        self.assertTrue(beta_version('0.1.0-beta.1'))
        for version in ('0.1.0', '0.1.0-dev.1', '0.1.0-beta.0', '0.1.0-beta.01', '0.1.0-beta.2+meta'):
            self.assertFalse(beta_version(version))
        self.assertLess(parse_version('0.1.0-beta.2'), parse_version('0.1.0-beta.10'))
        self.assertLess(parse_version('0.1.0-beta.10'), parse_version('0.1.0'))

    def test_plan_without_any_credentials(self):
        with patch.dict(os.environ, {}, clear=True), patch('beta.Release', side_effect=AssertionError):
            for route, targets in [('direct', beta.TARGETS), ('store', beta.STORE)]:
                for target in targets:
                    plan = beta.execute(
                        SimpleNamespace(source='files', route=route, operation='plan'), target, 'a' * 40
                    )
                    self.assertEqual(plan['distribution'], 'blocked')

    def test_offline_report_cannot_be_promoted_or_reused_after_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            config = root / 'config.json'
            config.write_text('{"schema":1}')
            args = SimpleNamespace(
                source='files',
                route='direct',
                config=config,
                parts=root / 'parts',
                output=root / 'beta',
                operation='rehearse',
            )
            self.enterContext(patch('beta.public_identity', return_value={'signer': 'test'}))
            with (
                patch('beta.check_credentials', return_value='fixture'),
                patch('beta.measure_input', return_value={'app': 'a' * 64}),
                patch('socket.socket.connect', side_effect=AssertionError),
            ):
                for target in [*beta.TARGETS, *beta.STORE]:
                    args.route = 'store' if target in beta.STORE else 'direct'
                    args.operation = 'rehearse'
                    beta.execute(args, target, 'a' * 40)
                    args.operation = 'verify'
                    beta.execute(args, target, 'a' * 40)
                    with self.assertRaises(ReleaseError):
                        beta.execute(args, target, 'b' * 40)
                    path = args.output / (target + '.json')
                    report = json.loads(path.read_bytes())
                    report['distribution'] = 'accepted'
                    path.write_text(json.dumps(report))
                    with self.assertRaises(ReleaseError):
                        beta.execute(args, target, 'a' * 40)

    def test_linux_does_not_require_apple_or_windows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            config = root / 'config.json'
            config.write_text('{"schema":1,"credentials":{"manifest_public":"PUB","manifest_private":"KEY"}}')
            args = SimpleNamespace(
                source='files',
                route='direct',
                config=config,
                parts=root / 'parts',
                output=root / 'beta',
                operation='check',
            )
            with patch.dict(os.environ, {}, clear=True):
                with self.assertRaisesRegex(ReleaseError, 'missing_credential'):
                    beta.execute(args, 'linux-x64', 'a' * 40)
            from subprocess import run

            private, public = root / 'key', root / 'pub'
            run(['openssl', 'genpkey', '-algorithm', 'ed25519', '-out', private], check=True)
            run(['openssl', 'pkey', '-in', private, '-pubout', '-out', public], check=True)
            for path in (private, public):
                path.chmod(0o600)
            with patch.dict(os.environ, {'PUB': str(public), 'KEY': str(private)}, clear=False):
                self.assertEqual(beta.execute(args, 'linux-arm64', 'a' * 40)['checked'], 'ed25519_key_pair')
                release = beta.Release(args.config, args.parts, args.output)
                for target, machine in [('linux-x64', 62), ('linux-arm64', 183)]:
                    stage = args.parts / target
                    header = bytearray(64)
                    header[:7] = b'\x7fELF\x02\x01\x01'
                    header[16:18] = (3).to_bytes(2, 'little')
                    header[18:20] = machine.to_bytes(2, 'little')
                    for name in release.expected_files(target):
                        path = stage / name
                        path.parent.mkdir(parents=True, exist_ok=True)
                        path.write_bytes(header)
                    metadata = dict(schema=1, target=target, version=release.version,
                                    revision='a' * 40, files=beta.inventory(stage))
                    (stage / 'stage.json').write_text(json.dumps(metadata))
                    args.operation = 'rehearse'
                    self.assertEqual(beta.execute(args, target, 'a' * 40)['remote'], {})
                    args.operation = 'verify'
                    beta.execute(args, target, 'a' * 40)
                    (stage / 'runtime' / target / 'savior').write_bytes(b'changed')
                    with self.assertRaisesRegex(ReleaseError, 'stage_digest_mismatch'):
                        beta.execute(args, target, 'a' * 40)
                args.operation = 'check'
                public.chmod(0o644)
                with self.assertRaisesRegex(ReleaseError, 'not_private'):
                    beta.execute(args, 'linux-x64', 'a' * 40)

    def test_pass_preserves_boundary_whitespace_in_passwords(self):
        keys = ('apple_p12', 'apple_api', 'apple_password')
        credentials = {key: 'SAVIOR_' + key.upper() + '_FILE' for key in keys}
        release = SimpleNamespace(config={'credentials': credentials})
        refs = {name.replace('_FILE', '_PASS'): 'org/savior/' + key for key, name in credentials.items()}
        password = b' \tleading and trailing\t '
        for ending in (b'', b'\n', b'\r\n'):
            with patch.dict(os.environ, refs, clear=True), patch('beta.run', side_effect=[
                base64.b64encode(b'fixture') + b'\n', base64.b64encode(b'api') + b'\n', password + ending,
            ]):
                with beta.signing_files('pass', 'darwin-arm64', release):
                    self.assertEqual(Path(os.environ['SAVIOR_APPLE_PASSWORD_FILE']).read_bytes(), password)

    def test_pass_enforces_one_source_and_cleans_up_on_failure(self):
        credentials = {
            key: 'SAVIOR_' + key.upper() + '_FILE' for key in ('manifest_public', 'manifest_private')
        }
        release = SimpleNamespace(config={'credentials': credentials})
        refs = {name.replace('_FILE', '_PASS'): 'org/savior/' + key for key, name in credentials.items()}
        with (
            patch.dict(os.environ, refs, clear=True),
            patch('beta.run', return_value=base64.b64encode(b'fixture')),
        ):
            with self.assertRaisesRegex(ReleaseError, 'abort'):
                with beta.signing_files('pass', 'linux-x64', release):
                    paths = [Path(os.environ[name]) for name in credentials.values()]
                    for path in paths:
                        self.assertEqual(path.read_bytes(), b'fixture')
                        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                    raise ReleaseError('abort')
            self.assertTrue(all(not path.exists() for path in paths))
            self.assertEqual(dict(os.environ), refs)
            os.environ['SAVIOR_MANIFEST_PUBLIC_FILE'] = 'duplicate'
            with self.assertRaisesRegex(ReleaseError, 'ambiguous'):
                with beta.signing_files('pass', 'linux-x64', release):
                    self.fail('mixed sources')

    def test_store_profile_must_match_team_platform_identity_and_expiry(self):
        team = 'U5XM88ADN3'
        profile = dict(
            TeamIdentifier=[team],
            Platform=['iOS'],
            DeveloperCertificates=[b'fixture'],
            Entitlements={'application-identifier': team + '.ai.yourmood.savior'},
            ExpirationDate=datetime.datetime(2099, 1, 1),
        )
        with patch('beta.check_pair', return_value=b'fixture'):
            for changes in [
                {},
                {'TeamIdentifier': ['other']},
                {'Platform': ['OSX']},
                {'ProvisionedDevices': ['device']},
                {'DeveloperCertificates': [b'other']},
                {'ExpirationDate': datetime.datetime(2001, 1, 1)},
            ]:
                release = SimpleNamespace(
                    secret=lambda name: name, command=lambda *args: plistlib.dumps(profile | changes)
                )
                if changes:
                    with self.assertRaisesRegex(ReleaseError, 'store_profile_mismatch'):
                        beta.provision(release, 'ios')
                else:
                    beta.provision(release, 'ios')

    def test_simulator_is_not_an_ios_distribution_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            release = SimpleNamespace(parts=Path(tmp).resolve())
            app = release.parts / beta.STORE['ios']
            app.mkdir(parents=True)
            (app / 'Savior').write_bytes(b'demo')
            for platform in ('iPhoneOS', 'iPhoneSimulator'):
                (app / 'Info.plist').write_bytes(
                    plistlib.dumps(
                        dict(
                            CFBundleIdentifier='ai.yourmood.savior',
                            CFBundleExecutable='Savior',
                            UIDeviceFamily=[1, 2],
                            CFBundleSupportedPlatforms=[platform],
                        )
                    )
                )
                if platform == 'iPhoneOS':
                    self.assertIn('Savior', beta.store_input(release, 'ios'))
                else:
                    with self.assertRaisesRegex(ReleaseError, 'device_build_required'):
                        beta.store_input(release, 'ios')

    def test_msix_must_match_the_reserved_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = dict(name='Reserved.Savior', publisher='CN=Test')
            release = SimpleNamespace(parts=Path(tmp).resolve(), config={'store': store})
            file = release.parts / beta.STORE['windows']
            file.parent.mkdir(parents=True)
            for name in ('YourMood.Savior.Sample', 'Reserved.Savior'):
                identity = f'<Identity Name="{name}" Publisher="CN=Test" ProcessorArchitecture="x64"/>'
                with zipfile.ZipFile(file, 'w') as package:
                    package.writestr('AppxManifest.xml', '<Package>' + identity + '</Package>')
                    package.writestr('Savior.exe', b'fixture')
                if name == store['name']:
                    self.assertIn('msix', beta.store_input(release, 'windows'))
                else:
                    with self.assertRaisesRegex(ReleaseError, 'store_identity_mismatch'):
                        beta.store_input(release, 'windows')
