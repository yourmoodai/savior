"""Rehearse the macOS release bundle without creating a publishable candidate."""
import argparse
import base64
import json
import os
from pathlib import Path
import shutil
import tarfile
import tempfile
import zipfile

from local import Release, ReleaseError, inventory, read_json, require, write_json
from macos_bundle import BUNDLE, LAUNCHER, NODE
from native_acceptance import macos_acceptance, run
from native_evidence import measure, release_record
from package import digest

TARGET = 'darwin-arm64'
DIRECTORY = Path('.cache/apple')


def configuration(private):
    credentials = {}
    for name in ('apple_p12', 'apple_password', 'apple_api'):
        prefix = 'SAVIOR_' + name.upper()
        data = base64.b64decode(os.environ.pop(prefix + '_BASE64', ''), validate=True)
        require(data, 'missing_' + name)
        path = private/name
        path.write_bytes(data)
        path.chmod(0o600)
        credentials[name] = prefix + '_FILE'
        os.environ[credentials[name]] = str(path)
    api = read_json(private/'apple_api')
    require(all(isinstance(api.get(k), str) and api[k] for k in ('issuer_id', 'key_id', 'private_key')),
            'invalid_apple_api_key')
    config = private/'config.json'
    write_json(config, {'schema': 1, 'credentials': credentials, 'identities': {
        'apple': os.environ.get('SAVIOR_APPLE_SHA256'), 'node_apple': os.environ.get('SAVIOR_NODE_APPLE_SHA256')}})
    return config


def prepare(release, directory):
    revision = os.environ['GITHUB_SHA']
    require(os.environ['GITHUB_RUN_ATTEMPT'] == '1' and os.environ['GITHUB_WORKFLOW_REF'] ==
            os.environ['GITHUB_REPOSITORY'] + '/.github/workflows/apple-rehearsal.yml@refs/heads/main',
            'unexpected_apple_rehearsal')
    stage = directory/'stage.zip'
    with stage.open('rb') as stream:
        archive = measure(stream)
    with zipfile.ZipFile(stage) as bundle:
        expected = release.expected_files(TARGET) | {'stage.json'}
        require(len(bundle.namelist()) == len(expected) and set(bundle.namelist()) == expected,
                'invalid_stage_inventory')
        with bundle.open('native/savior.darwin-arm64.node') as binary:
            addon = measure(binary)
        record = release_record(directory/'native-evidence.json', os.environ['NATIVE_SHA256'],
                                TARGET, addon, revision, os.environ)
        require(record['archive'] == archive, 'native_stage_archive_changed')
        bundle.extractall(release.parts/TARGET)
    release.verify_stage(TARGET, revision)
    return {'revision': revision, 'run_id': record['run_id'], 'attempt': record['attempt'],
            'stage_sha256': archive['sha256'], 'native_evidence_sha256': os.environ['NATIVE_SHA256']}


def sign(directory, private):
    require(not (directory/'work').exists(), 'rehearsal_already_started')
    release = Release(configuration(private), directory/'inputs', directory/'work')
    report = prepare(release, directory)
    report['identities'] = {key: release.fingerprint(key) for key in ('apple', 'node_apple')}
    release.output.mkdir(mode=0o700)
    release.state = {'checks': {}}
    try:
        release.verify_apple_certificate()
        shutil.copytree(release.parts, release.work_parts)
        release.sign_apple_bundle()
        release.verify_apple_bundle()
        part = release.work_parts/TARGET
        require(digest(part/NODE) == digest(release.parts/TARGET/'runtime/darwin-arm64/node'),
                'bundled_node_changed')
        release.state['checks']['signatures'] = 'verified'
        release.state['signed_inventory'] = inventory(release.work_parts)
        release.notarize()
        with tarfile.open(directory/'bundle.tar', 'w') as archive:
            archive.add(part/BUNDLE, arcname=BUNDLE)
        report['bundle_sha256'] = digest(directory/'bundle.tar')
    finally:
        # Only public evidence crosses the signing boundary, including on uncertain uploads.
        for key in ('checks', 'submission', 'submission_unknown', 'payload_sha256'):
            if key in release.state:
                report[key] = release.state[key]
        write_json(directory/'signing.json', report)


def verify(directory):
    evidence = directory/'signing.json'
    require(digest(evidence) == os.environ['SIGNING_SHA256'], 'signing_evidence_changed')
    report = read_json(evidence)
    require(report['revision'] == os.environ['GITHUB_SHA'] and str(report['run_id']) == os.environ['GITHUB_RUN_ID']
            and str(report['attempt']) == os.environ['GITHUB_RUN_ATTEMPT'], 'signing_run_changed')
    require(report['checks']['apple_notarization'] == 'accepted'
            and digest(directory/'bundle.tar') == report['bundle_sha256'], 'stapled_bundle_changed')
    report['checks']['native_acceptance'] = 'failed'
    try:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with tarfile.open(directory/'bundle.tar') as archive:
                archive.extractall(root, filter='data')
            with macos_acceptance(root, report['identities']):
                require(run(str(root/LAUNCHER), '-p', 'process.platform + "-" + process.arch').strip()
                        == TARGET.encode(), 'unexpected_bundled_runtime')
                report['checks']['offline_first_launch'] = 'passed'
        report['checks'].update(apple_stapling='validated', gatekeeper='accepted', native_acceptance='passed')
    finally:
        write_json(directory/'acceptance.json', report)
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
            print('```json', json.dumps(report, indent=2), '```', sep='\n', file=summary)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('sign', 'verify'))
    if parser.parse_args().operation == 'sign':
        try:
            with tempfile.TemporaryDirectory() as private:
                sign(DIRECTORY.resolve(), Path(private).resolve())
        except ReleaseError as error:
            raise SystemExit(str(error)) from None
        except Exception:
            raise SystemExit('apple_rehearsal_failed_check_inputs_and_signing_evidence') from None
    else:
        verify(DIRECTORY.resolve())
