"""Assemble the invited macOS companion. Only the signed lane produces a distributable ZIP."""
import argparse
import datetime
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APP = 'ai.yourmood.moodring'
EXT = APP + '.proxy'
HOST = 'echo.moodring.yourmood.ai'
NET = 'com.apple.developer.networking.networkextension'
INSTALL = 'com.apple.developer.system-extension.install'
GROUP = 'com.apple.security.application-groups'


def run(*command):
    subprocess.run(command, check=True, cwd=ROOT)


def output(*command):
    return subprocess.check_output(command, cwd=ROOT)


def digest(path):
    with path.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def validate_profile(path, bundle, team, group, identity):
    profile = plistlib.loads(output('security', 'cms', '-D', '-i', path))
    allowed = profile['Entitlements']
    wanted = {NET: ['app-proxy-provider-systemextension'], GROUP: [group],
              'com.apple.application-identifier': f'{team}.{bundle}', 'com.apple.developer.team-identifier': team}
    if bundle == APP:
        wanted[INSTALL] = True
    if (profile['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
            or team not in profile['TeamIdentifier'] or profile.get('ProvisionedDevices')
            or not profile.get('ProvisionsAllDevices') or allowed.get('get-task-allow')
            or identity not in [hashlib.sha1(cert).hexdigest().upper() for cert in profile['DeveloperCertificates']]):
        raise ValueError('invalid_distribution_profile')
    for name, required in wanted.items():
        permitted = allowed.get(name)
        if isinstance(required, list):
            if not isinstance(permitted, list) or not set(required).issubset(permitted):
                raise ValueError('missing_profile_entitlement: ' + name)
        elif required != permitted:
            raise ValueError('profile_entitlement_mismatch: ' + name)
    return wanted


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--signed', action='store_true')
    parser.add_argument('--build-number', type=int, default=1)
    parser.add_argument('--address', action='append', default=[], type=ipaddress.ip_address)
    args = parser.parse_args()
    if args.build_number < 1:
        parser.error('positive_build_number_required')
    team = os.environ.get('MOODRING_TEAM_ID', '')
    revision = output('git', 'rev-parse', 'HEAD').decode().strip()
    ident = os.environ.get('MOODRING_SIGN_ID', '').upper()
    group = team + '.' + APP
    profiles = {}
    if args.signed:
        if (not re.fullmatch('[A-Z0-9]{10}', team) or not re.fullmatch('[A-F0-9]{40}', ident)
                or not os.environ.get('NOTARYTOOL_PROFILE') or not args.address):
            parser.error('signed_pilot_inputs_missing')
        if output('git', 'status', '--porcelain'):
            parser.error('signed_pilot_requires_clean_revision')
        identity_line = re.search(rf'{ident} "Developer ID Application: [^"\n]+ \({team}\)"', output(
            'security', 'find-identity', '-v', '-p', 'codesigning').decode())
        if not identity_line:
            parser.error('expected_developer_id_application')
        live = {ipaddress.ip_address(item[4][0]) for item in socket.getaddrinfo(HOST, 443, type=socket.SOCK_STREAM)}
        if set(args.address) != live or not all(ip.is_global for ip in live):
            parser.error('receiver_address_mismatch')
        for bundle, key in [(APP, 'MOODRING_APP_PROFILE'), (EXT, 'MOODRING_EXTENSION_PROFILE')]:
            path = Path(os.environ[key]).resolve(strict=True)
            profiles[bundle] = path, validate_profile(path, bundle, team, group, ident)

    root = ROOT / '.cache/network/moodring'
    root.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(dir=root, prefix=f'build-{args.build_number}-'))
    contents = stage / 'Moodring.app/Contents'
    resources = contents / 'Resources'
    helpers = contents / 'Helpers'
    binary = contents / 'MacOS/Moodring'
    for directory in (helpers, resources / 'model', binary.parent):
        directory.mkdir(parents=True)
    run('cargo', 'build', '--locked', '--release', '-p', 'savior-network')
    run(sys.executable, 'scripts/build-network-macos.py', '--configuration', 'release')
    source = ROOT / 'platforms/macos'
    run('xcrun', 'swiftc', '-swift-version', '5', '-target', 'arm64-apple-macos15.0', '-warnings-as-errors', '-O',
        '-parse-as-library', source / 'Policy.swift', source / 'PilotInventory.swift', source / 'Moodring.swift', '-o', binary)
    gateway = helpers / 'savior-network'
    shutil.copy2(ROOT / 'target/release/savior-network', gateway)
    ext = contents / 'Library/SystemExtensions' / (EXT + '.systemextension')
    shutil.copytree(ROOT / '.cache/network/macos/release' / 'com.yourmood.savior.network.proxy.systemextension', ext)
    info = dict(CFBundleIdentifier=APP, CFBundleName='Moodring', CFBundleDisplayName='Moodring',
                CFBundleExecutable='Moodring', CFBundlePackageType='APPL', CFBundleVersion=str(args.build_number),
                CFBundleShortVersionString='0.1.0', LSMinimumSystemVersion='15.0',
                NSSystemExtensionUsageDescription='Route the enrolled Claude Code synthetic case to the Moodring receiver.')
    (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
    ext_info = ext / 'Contents/Info.plist'
    info = plistlib.loads(ext_info.read_bytes())
    info['CFBundleIdentifier'] = EXT
    info['CFBundleVersion'] = str(args.build_number)
    info['NetworkExtension']['NEMachServiceName'] = group + '.proxy'
    ext_info.write_bytes(plistlib.dumps(info))
    model = next(model for model in json.loads((ROOT / 'models/catalog.json').read_text())['models'] if model['id'] == 'mudes/en-base')
    model_dir = Path(os.environ.get('SAVIOR_MODEL_DIR', ROOT / '.cache/models/mudes-en-base'))
    for artifact in model['artifacts']:
        target = resources / 'model' / artifact['file']
        shutil.copyfile(model_dir / artifact['file'], target)
        if digest(target) != artifact['sha256']:
            raise ValueError('model_hash_mismatch')
    for src in ('LICENSE', 'NOTICE', 'models/NOTICE', 'models/LICENSE-APACHE-2.0'):
        shutil.copy2(ROOT / src, resources / src.replace('/', '-'))
    app = contents.parent
    if args.signed:
        run('codesign', '--force', '--timestamp', '--options', 'runtime', '--sign', ident,
            '--identifier', APP + '.gateway', gateway)
        for bundle, path in [(EXT, ext), (APP, app)]:
            profile, entitlements = profiles[bundle]
            shutil.copy2(profile, path / 'Contents/embedded.provisionprofile')
            (stage / (bundle + '.plist')).write_bytes(plistlib.dumps(entitlements))
        run('codesign', '--force', '--timestamp', '--options', 'runtime', '--sign', ident,
            '--entitlements', stage / (EXT + '.plist'), ext)
    inventory = dict(schema=1, revision=revision, build=args.build_number, team=team, addresses=list(map(str,args.address)),
                     receiver=HOST, gateway_sha256=digest(gateway), extension_sha256=digest(ext / 'Contents/MacOS/savior-network-extension'),
                     model=model, client_version='2.1.330', signed_lane=args.signed)
    (resources / 'inventory.json').write_text(json.dumps(inventory, indent=2) + '\n')
    if args.signed:
        run('codesign', '--force', '--timestamp', '--options', 'runtime', '--sign', ident,
            '--entitlements', stage / (APP + '.plist'), app)
        run('codesign', '--verify', '--deep', '--strict', app)
        upload = stage / 'notary-submission.zip'
        run('ditto', '-c', '-k', '--keepParent', app, upload)
        submission = json.loads(output('xcrun', 'notarytool', 'submit', upload, '--keychain-profile',
                                       os.environ['NOTARYTOOL_PROFILE'], '--wait', '--output-format', 'json'))
        if submission['status'] != 'Accepted':
            raise ValueError('notarization_incomplete')
        run('xcrun', 'stapler', 'staple', app)
        run('xcrun', 'stapler', 'validate', app)
        run('spctl', '--assess', '--type', 'execute', app)
        archive = stage / f'Moodring-0.1.0-pilot.{args.build_number}.zip'
        run('ditto', '-c', '-k', '--keepParent', app, archive)
        (stage / 'SHA256SUMS').write_text(f'{digest(archive)}  {archive.name}\n')
    print(json.dumps(dict(app=str(app), signed=args.signed, build=args.build_number)))


if __name__ == '__main__':
    main()
