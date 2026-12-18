"""Offline beta preparation. No command has an upload or provider client."""

import argparse
import base64
from contextlib import contextmanager
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import uuid
import xml.etree.ElementTree as ET
import zipfile

from local import ROOT, Release, ReleaseError, inventory, read_json, require, run, safe_path, write_json
from macos_bundle import create as bundle
from native_evidence import verify_addon_architecture
from package import TARGETS, digest, verify_linux_architecture
from version_gate import beta_version, release_version
from windows_identity import profile_eku

STORE = {
    'macos': 'macos/release/Savior.app',
    'ios': 'device/release/Savior.app',
    'windows': 'windows/release/Savior.msix',
}
REMOTE = {
    'darwin-arm64': 'apple_notary',
    'win32-x64': 'authenticode_timestamp',
    'ios': 'testflight',
    'macos': 'testflight',
    'windows': 'store_private_audience',
}


@contextmanager
def signing_files(source, target, release):
    """Resolve only explicitly selected references into private, short-lived files."""
    if source == 'files':
        yield
        return
    keys = {
        'darwin-arm64': ['apple_p12', 'apple_api', 'apple_password'],
        'win32-x64': ['windows_password', 'windows_ca', 'timestamp_ca'],
        'ios': ['distribution_p12', 'distribution_password', 'ios_profile'],
        'macos': ['distribution_p12', 'distribution_password', 'macos_profile'],
        'windows': [],
    }.get(target, ['manifest_private', 'manifest_public'])
    if target == 'win32-x64' and release.config['windows']['storetype'] != 'TRUSTEDSIGNING':
        keys.append('windows_keystore')
    with tempfile.TemporaryDirectory(prefix='savior-beta-') as tmp:
        folder = Path(tmp).resolve()
        created = []
        try:
            for key in keys:
                name = 'SAVIOR_' + key.upper()
                variable = name + '_FILE'
                require(
                    release.config['credentials'][key] == variable and variable not in os.environ,
                    'ambiguous_credential_source',
                )
                ref = os.environ.get(name + '_PASS', '')
                require(
                    re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9./_@-]*', ref) and '..' not in ref.split('/'),
                    'missing_or_invalid_pass_reference',
                )
                data = run(['pass', 'show', ref]).removesuffix(b'\n').removesuffix(b'\r')
                if key.endswith('_password'):
                    require(b'\n' not in data and b'\r' not in data, 'multiline_password')
                else:
                    data = base64.b64decode(data, validate=True)
                require(data, 'empty_credential')
                path = folder / key
                path.write_bytes(data)
                path.chmod(0o600)
                os.environ[variable] = str(path)
                created.append(variable)
            yield
        finally:
            for variable in created:
                del os.environ[variable]


def certificate(release, data, pin):
    release.command('openssl', 'x509', '-checkend', '0', '-noout', data=data)
    der = release.command('openssl', 'x509', '-outform', 'DER', data=data)
    require(hashlib.sha256(der).hexdigest() == release.fingerprint(pin), 'certificate_pin_mismatch')
    return der


def check_pair(release, key, password, pin):
    args = ['pkcs12', '-in', release.secret(key), '-passin', 'file:' + str(release.secret(password))]
    try:
        cert = release.command('openssl', *args, '-clcerts', '-nokeys')
    except ReleaseError as error:
        if str(error) != 'tool_failed':
            raise
        args.insert(1, '-legacy')
        cert = release.command('openssl', *args, '-clcerts', '-nokeys')
    der = certificate(release, cert, pin)
    if pin in ('apple', 'distribution'):
        subject = release.command('openssl', 'x509', '-subject', '-nameopt', 'RFC2253', '-noout', data=cert)
        require(re.search(rb'(?:^|,|=)OU=U5XM88ADN3(?:,|$)', subject.strip()), 'wrong_apple_team')
        if pin == 'apple':
            require(b'CN=Developer ID Application:' in subject, 'wrong_certificate_purpose')
        else:
            require(
                b'CN=Apple Distribution:' in subject or b'CN=3rd Party Mac Developer Application:' in subject,
                'wrong_certificate_purpose',
            )
    private = release.command('openssl', *args, '-nocerts', '-nodes')
    require(
        release.command('openssl', 'pkey', '-pubout', data=private)
        == release.command('openssl', 'x509', '-pubkey', '-noout', data=cert),
        'key_mismatch',
    )
    return der


def provision(release, target):
    der = check_pair(release, 'distribution_p12', 'distribution_password', 'distribution')
    profile = release.command(
        'openssl', 'cms', '-verify', '-inform', 'DER', '-noverify', '-in', release.secret(target + '_profile')
    )
    info = plistlib.loads(profile)
    entitlements = info['Entitlements']
    app = entitlements.get('application-identifier') or entitlements.get('com.apple.application-identifier')
    require(
        info['TeamIdentifier'] == ['U5XM88ADN3']
        and app == 'U5XM88ADN3.ai.yourmood.savior'
        and der in info['DeveloperCertificates']
        and info['ExpirationDate'] > datetime.datetime.now(datetime.UTC).replace(tzinfo=None)
        and not info.get('ProvisionedDevices')
        and not info.get('ProvisionsAllDevices')
        and not entitlements.get('get-task-allow')
        and ('iOS' if target == 'ios' else 'OSX') in info['Platform'],
        'store_profile_mismatch',
    )


def check_credentials(release, target):
    if target == 'darwin-arm64':
        require(shutil.which(release.tools['rcodesign']), 'missing_rcodesign')
        check_pair(release, 'apple_p12', 'apple_password', 'apple')
        release.fingerprint('node_apple')
        key = read_json(release.secret('apple_api'))
        uuid.UUID(key['issuer_id'])
        require(re.fullmatch('[A-Z0-9]{10}', key['key_id']), 'invalid_key_id')
        der = base64.b64decode(key['private_key'], validate=True)
        release.command('openssl', 'pkey', '-inform', 'DER', '-check', '-noout', data=der)
        return 'developer_id_pair_and_api_key_structure'
    if target in ('macos', 'ios'):
        provision(release, target)
        return 'distribution_pair_and_profile_contents'
    if target == 'windows':
        require(
            release.config['store']['name']
            and release.config['store']['name'] != 'YourMood.Savior.Sample'
            and release.config['store']['publisher'].startswith('CN='),
            'missing_partner_center_identity',
        )
        return 'partner_center_configuration_only'
    if target == 'win32-x64':
        release.preflight_windows_provider()
        release.fingerprint('node_windows')
        for name in ('jsign', 'osslsigncode'):
            require(shutil.which(release.tools[name]), 'missing_' + name)
        for key in ('windows_ca', 'timestamp_ca'):
            release.command('openssl', 'x509', '-checkend', '0', '-noout', '-in', release.secret(key))
        if release.config['windows']['storetype'] == 'PKCS12':
            check_pair(release, 'windows_keystore', 'windows_password', 'windows')
            return 'authenticode_pair'
        if not profile_eku(release.config):
            release.fingerprint('windows')
        return 'provider_configuration_only'
    release.command(
        'node',
        ROOT / 'scripts/release/check-key.mjs',
        release.secret('manifest_public'),
        data=release.secret('manifest_private').read_bytes(),
    )
    return 'ed25519_key_pair'


def store_input(release, target):
    path = safe_path(release.parts / STORE[target])
    if target == 'windows':
        with zipfile.ZipFile(path) as package:
            manifest = ET.fromstring(package.read('AppxManifest.xml'))
            identity = manifest.find('{*}Identity')
            require(
                identity.get('ProcessorArchitecture') == 'x64'
                and 'Savior.exe' in package.namelist()
                and identity.get('Name') == release.config['store']['name']
                and identity.get('Publisher') == release.config['store']['publisher']
                and identity.get('Name') != 'YourMood.Savior.Sample',
                'store_identity_mismatch',
            )
        return {'msix': digest(path)}
    files = inventory(path)
    folder = path / 'Contents' if target == 'macos' else path
    info = plistlib.loads((folder / 'Info.plist').read_bytes())
    require(
        info['CFBundleIdentifier'] == 'ai.yourmood.savior' and info['CFBundleExecutable'] == 'Savior',
        'wrong_store_bundle',
    )
    if target == 'ios':
        require(
            info['UIDeviceFamily'] == [1, 2]
            and info['CFBundleSupportedPlatforms'] == ['iPhoneOS']
            and (folder / 'Savior').is_file(),
            'device_build_required',
        )
    else:
        require((folder / 'MacOS/Savior').is_file(), 'missing_macos_executable')
        run(['codesign', '--verify', '--strict', path])
        entitlements = run(['codesign', '-d', '--entitlements', '-', '--xml', path])
        require(plistlib.loads(entitlements)['com.apple.security.app-sandbox'] is True, 'sandbox_required')
    return files


def measure_input(release, target, revision):
    if target in STORE:
        return store_input(release, target)
    stage = release.parts / target
    files = release.verify_stage(target, revision)
    addon = stage / 'native' / ('savior.' + TARGETS[target][2] + '.node')
    with addon.open('rb') as stream:
        verify_addon_architecture(stream, target, addon.stat().st_size)
    verify_linux_architecture(stage, target)
    if target == 'win32-x64':
        release.verify_windows(stage / 'runtime/win32-x64/node.exe', release.fingerprint('node_windows'))
    if target == 'darwin-arm64':
        release.verify_apple(stage / 'runtime/darwin-arm64/node', release.fingerprint('node_apple'))
        with tempfile.TemporaryDirectory(dir=release.output) as tmp:
            work = Path(tmp) / target
            shutil.copytree(stage, work)
            bundle(work, release.version)
    return files


def public_identity(release, target):
    if target == 'darwin-arm64':
        key = read_json(release.secret('apple_api'))
        der = base64.b64decode(key['private_key'], validate=True)
        public = release.command('openssl', 'pkey', '-inform', 'DER', '-pubout', '-outform', 'DER', data=der)
        return {
            'certificate': release.fingerprint('apple'),
            'node': release.fingerprint('node_apple'),
            'api_public_key': hashlib.sha256(public).hexdigest(),
        }
    if target in ('macos', 'ios'):
        return {
            'certificate': release.fingerprint('distribution'),
            'profile': digest(release.secret(target + '_profile')),
        }
    if target == 'windows':
        return {key: release.config['store'][key] for key in ('name', 'publisher')}
    if target == 'win32-x64':
        return {
            'signer': profile_eku(release.config) or release.fingerprint('windows'),
            'node': release.fingerprint('node_windows'),
            'provider': release.config['windows']['storetype'],
        }
    return {'manifest_public': digest(release.secret('manifest_public'))}


def evidence(release, target, revision):
    checked = check_credentials(release, target)
    files = measure_input(release, target, revision)
    return {
        'schema': 1,
        'target': target,
        'revision': revision,
        'version': release.version,
        'inputs': files,
        'checked': checked,
        'identity': public_identity(release, target),
        'route': 'store' if target in STORE else 'direct',
        'remote': {REMOTE[target]: 'simulated'} if target in REMOTE else {},
        'distribution': 'blocked',
        'native_acceptance': 'unverified',
    }


def execute(args, target, revision):
    result = {'target': target, 'route': args.route, 'operation': args.operation}
    if args.operation == 'plan':
        return dict(result, remote=REMOTE.get(target, 'none'), distribution='blocked')
    parts = args.parts or ROOT / '.cache' / ('samples' if args.route == 'store' else 'parts')
    release = Release(args.config, parts, args.output)
    with signing_files(args.source, target, release):
        return inspect_release(release, args.operation, target, revision, result)


def inspect_release(release, operation, target, revision, result):
    if operation == 'check':
        return dict(result, checked=check_credentials(release, target))
    release.output.mkdir(mode=0o700, parents=True, exist_ok=True)
    report = safe_path(release.output / (target + '.json'))
    expected = evidence(release, target, revision)
    if operation == 'rehearse':
        write_json(report, expected)
    else:
        require(read_json(report) == expected, 'offline_evidence_mismatch')
    return dict(result, checked=expected['checked'], remote=expected['remote'], distribution='blocked')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('plan', 'check', 'rehearse', 'verify'))
    parser.add_argument('--route', choices=('direct', 'store'), default='direct')
    parser.add_argument('--source', choices=('files', 'pass'), default='files')
    parser.add_argument('--target', required=True)
    parser.add_argument('--config', type=Path, default=ROOT / 'scripts/release/local.example.json')
    parser.add_argument('--parts', type=Path, help='stage root, defaults to .cache/parts or .cache/samples')
    parser.add_argument('--output', type=Path, default=ROOT / '.cache/beta')
    args = parser.parse_args()
    available = STORE if args.route == 'store' else TARGETS
    if args.target != 'all' and args.target not in available:
        parser.error('unsupported route and target')
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    version = release_version(ROOT)
    if os.environ.get('GITHUB_REF', '').startswith('refs/tags/v'):
        require(
            beta_version(version) and os.environ['GITHUB_REF'] == 'refs/tags/v' + version, 'beta_tag_mismatch'
        )
    failed = []
    for target in available if args.target == 'all' else [args.target]:
        try:
            result = execute(args, target, revision)
        except (
            ReleaseError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
            AttributeError,
            zipfile.BadZipFile,
            plistlib.InvalidFileException,
            ET.ParseError,
            subprocess.SubprocessError,
        ) as exc:
            failed.append(target)
            result = {
                'target': target,
                'blocked': str(exc) if isinstance(exc, ReleaseError) else 'invalid_or_missing_input',
            }
        print(json.dumps(result, sort_keys=True))
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
