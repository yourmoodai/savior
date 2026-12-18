"""Measure the approved native stage in an isolated, read-only Actions job."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import tomllib
import zipfile


PLATFORMS = {
    'darwin-arm64': ('macos-15', 'darwin-arm64'),
    'linux-arm64': ('ubuntu-24.04-arm', 'linux-arm64-gnu'),
    'linux-x64': ('ubuntu-24.04', 'linux-x64-gnu'),
    'win32-x64': ('windows-2022', 'win32-x64-msvc'),
}
RECIPE = ('.github/actions/release-build/action.yml', 'Cargo.toml', 'Cargo.lock',
          'package.json', 'package-lock.json', 'rust-toolchain.toml',
          'crates/node/Cargo.toml', 'crates/node/build.rs', 'scripts/release/package.py',
          'scripts/release/measure.py')


def git(*args):
    return subprocess.check_output(['git', *args])


def commit_parents(revision):
    return git('rev-list', '--parents', '--max-count=1', revision).decode().split()[1:]


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', path]))


def measure(stream):
    digest = hashlib.sha256()
    length = 0
    while data := stream.read(1024 * 1024):  # 1 MiB
        digest.update(data)
        length += len(data)
    return {'bytes': length, 'sha256': digest.hexdigest()}


def verify_addon_architecture(binary, target, size):
    header = binary.read(64)  # 64-byte ELF64 or DOS header
    if target in ('linux-arm64', 'linux-x64'):
        machine = {'linux-arm64': 183, 'linux-x64': 62}[target]
        valid = (len(header) == 64 and header[:7] == b'\x7fELF\x02\x01\x01'
                 and int.from_bytes(header[16:18], 'little') == 3  # ET_DYN
                 and int.from_bytes(header[18:20], 'little') == machine)
    elif target == 'darwin-arm64':
        valid = (len(header) >= 32 and header[:4] == b'\xcf\xfa\xed\xfe'
                 and int.from_bytes(header[4:8], 'little') == 0x0100000C  # CPU_TYPE_ARM64
                 and int.from_bytes(header[12:16], 'little') in (6, 8))  # dylib or bundle
    elif target == 'win32-x64':
        offset = int.from_bytes(header[60:64], 'little')
        valid = len(header) == 64 and header[:2] == b'MZ' and 64 <= offset <= size - 26
        if valid:
            binary.seek(offset)
            pe = binary.read(26)  # signature, COFF header and optional-header magic
            optional_size = int.from_bytes(pe[20:22], 'little')
            valid = (pe[:6] == b'PE\0\0\x64\x86' and pe[24:26] == b'\x0b\x02'
                     and 2 <= optional_size <= size - offset - 24
                     and int.from_bytes(pe[22:24], 'little') & 0x2000 != 0)  # IMAGE_FILE_DLL
    else:
        valid = False
    if not valid:
        raise ValueError('native_addon_architecture_mismatch')


def measure_stage(archive, target, revision, declaration):
    addon = 'native/savior.' + PLATFORMS[target][1] + '.node'
    names = (addon, 'native/index.d.ts', 'stage.json')
    with zipfile.ZipFile(archive) as bundle:
        members = bundle.namelist()
        if any(members.count(name) != 1 for name in names):
            raise ValueError('invalid_native_stage_members')
        for name, limit in zip(names, (256 * 1024**2, 1024**2, 1024**2)):  # 256 MiB, 1 MiB
            entry = bundle.getinfo(name)
            if not 0 < entry.file_size <= limit or entry.external_attr >> 28 not in (0, 8):
                raise ValueError('invalid_native_stage_entry')
        metadata = json.loads(bundle.read('stage.json'))
        with bundle.open(addon) as binary:
            verify_addon_architecture(binary, target, bundle.getinfo(addon).file_size)
            binary.seek(0)
            output = measure(binary)
        if (metadata.get('schema') != 1 or metadata.get('target') != target
                or metadata.get('revision') != revision
                or bundle.read('native/index.d.ts') != declaration
                or metadata['files'].get('native/index.d.ts') != hashlib.sha256(declaration).hexdigest()
                or metadata['files'].get(addon) != output['sha256']):
            raise ValueError('native_stage_source_mismatch')
        return output


def verify_collector(workflows, name, ref, sha):
    for item in workflows:
        path, _, revision = item['path'].rpartition('@')
        if path != name or item.get('sha') != sha:
            continue
        recorded_ref = item.get('ref')
        if revision == sha and recorded_ref in (None, ref):
            return
        if recorded_ref == ref and revision in (ref, ref.split('/', 2)[-1]):
            return
    raise ValueError('native_collector_identity_mismatch')


def verify_producer(run, artifact, env):
    repo = env['GITHUB_REPOSITORY']
    workflow = env['GITHUB_WORKFLOW_REF'].partition('@')[0]
    ref = env['GITHUB_WORKFLOW_REF'].partition('@')[2]
    release = workflow == repo + '/.github/workflows/release.yml'
    if release:
        allowed = ref.startswith('refs/tags/v') and run['event'] == 'push'
    elif workflow == repo + '/.github/workflows/apple-rehearsal.yml':
        allowed = (ref == 'refs/heads/main' and run['event'] == 'workflow_dispatch'
                   and run['head_sha'] == env['GITHUB_WORKFLOW_SHA'] and run['run_attempt'] == 1
                   and env['STAGE_TARGET'] == 'darwin-arm64' and not env.get('STAGE_BASE')
                   and not env.get('STAGE_HEAD'))
    else:
        allowed = (workflow in {repo + '/.github/workflows/pr-validation.yml',
                                repo + '/.github/workflows/qualification.yml'}
                   and ref == 'refs/heads/main')
    if not allowed:
        raise ValueError('unexpected_native_workflow')
    binding = artifact['workflow_run']
    caller = workflow.removeprefix(repo + '/')
    path, qualified, revision = run['path'].partition('@')
    if (run['repository']['full_name'] != repo or str(run['repository']['id']) != env['GITHUB_REPOSITORY_ID']
            or path != caller or (qualified and revision not in (ref, ref.split('/', 2)[-1], env['GITHUB_WORKFLOW_SHA']))
            or str(run['id']) != env['GITHUB_RUN_ID']
            or str(run['run_attempt']) != env['GITHUB_RUN_ATTEMPT']
            or binding['id'] != run['id'] or binding['repository_id'] != run['repository']['id']
            or binding['head_repository_id'] != binding['repository_id'] or binding['head_sha'] != run['head_sha']
            or artifact['created_at'] < run['run_started_at'] or artifact['expired']
            or str(artifact['id']) != env['STAGE_ID'] or artifact['name'] != env['STAGE_TARGET']
            or artifact['digest'] != 'sha256:' + env['STAGE_SHA256']):
        raise ValueError('native_stage_producer_mismatch')
    return caller


def release_record(path, checksum, target, addon, revision, env):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 131_072:  # 128 KiB
        raise ValueError('invalid_native_qualification')
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != checksum:
        raise ValueError('native_qualification_changed')
    record = json.loads(data)
    if (record['schema'] != 1 or record['target'] != target or record['revision'] != revision
            or record['head'] != revision or record['base'] is not None or record['addon'] != addon
            or record['repository'] != env['GITHUB_REPOSITORY']
            or str(record['repository_id']) != env['GITHUB_REPOSITORY_ID']
            or record['workflow_ref'] != env['GITHUB_WORKFLOW_REF']
            or record['workflow_sha'] != env['GITHUB_SHA'] or str(record['run_id']) != env['GITHUB_RUN_ID']
            or str(record['attempt']) != env['GITHUB_RUN_ATTEMPT']):
        raise ValueError('native_qualification_mismatch')
    return record


def release_records(directory, build, env):
    expected = json.loads(env['NATIVE_EVIDENCE_SHA256'])
    if set(expected) != set(PLATFORMS) or set(build['inputs']) != set(PLATFORMS):
        raise ValueError('missing_native_qualification')
    records = {}
    for target, checksum in expected.items():
        path = directory / f"native-evidence-{target}-{env['GITHUB_RUN_ATTEMPT']}" / 'native-evidence.json'
        records[target] = release_record(path, checksum, target, build['inputs'][target], build['revision'], env)
    return records


def verify_toolchain(versions, rust_config, action):
    channel = tomllib.loads(rust_config.decode())['toolchain']['channel']
    node = re.findall(rb'^\s*node-version: ([0-9]+\.[0-9]+\.[0-9]+)\s*$', action, re.MULTILINE)
    if (len(node) != 1 or versions.get('node') != 'v' + node[0].decode()
            or ('release: ' + channel) not in versions.get('rustc', '').splitlines()
            or not re.fullmatch(r'[1-9][0-9]*', versions.get('node_api', ''))
            or int(versions['node_api']) < 8):
        raise ValueError('native_toolchain_mismatch')


def main():
    env = os.environ
    target = env['STAGE_TARGET']
    revision = env['STAGE_REVISION']
    if (target not in PLATFORMS or PLATFORMS[target][0] != env['STAGE_RUNNER']
            or not re.fullmatch(r'[a-f0-9]{40}', revision)
            or not re.fullmatch(r'[a-f0-9]{64}', env['STAGE_SHA256'])
            or not all(re.fullmatch(r'[1-9][0-9]*', env[k]) for k in
                       ('GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'STAGE_ID'))):
        raise ValueError('invalid_native_stage_binding')
    repo = 'repos/' + env['GITHUB_REPOSITORY']
    run = api(f"{repo}/actions/runs/{env['GITHUB_RUN_ID']}/attempts/{env['GITHUB_RUN_ATTEMPT']}")
    workflow_sha = env['GITHUB_WORKFLOW_SHA']
    collector = env['GITHUB_REPOSITORY'] + '/.github/workflows/native-stage.yml'
    verify_collector(run.get('referenced_workflows', []), collector,
                     env['GITHUB_WORKFLOW_REF'].partition('@')[2], workflow_sha)
    artifact_path = f"{repo}/actions/artifacts/{env['STAGE_ID']}"
    artifact = api(artifact_path)
    caller = verify_producer(run, artifact, env)
    parents = commit_parents(revision)
    base, head = env.get('STAGE_BASE'), env.get('STAGE_HEAD')
    if base or head:
        standalone = caller == '.github/workflows/qualification.yml'
        if parents != [base, head] and not (standalone and revision == head):
            raise ValueError('native_stage_merge_changed')
    elif caller == '.github/workflows/pr-validation.yml' or revision != run['head_sha']:
        raise ValueError('native_stage_checkout_changed')
    declaration = git('show', revision + ':crates/node/api-v1.d.ts')
    sources = {name: git('show', revision + ':' + name) for name in RECIPE}
    recipe = {name: hashlib.sha256(data).hexdigest() for name, data in sources.items()}
    toolchain = json.loads(env['STAGE_TOOLCHAIN'])
    verify_toolchain(toolchain, sources['rust-toolchain.toml'], sources['.github/actions/release-build/action.yml'])
    with tempfile.TemporaryFile() as archive:
        for delay in (1, 3, 0):
            archive.seek(0)
            archive.truncate()
            download = subprocess.run(['gh', 'api', artifact_path + '/zip'], stdout=archive, timeout=150)
            if download.returncode == 0:
                break
            if not delay:
                raise ValueError('native_stage_download_failed')
            time.sleep(delay)
        archive.seek(0)
        snapshot = measure(archive)
        if snapshot != {'bytes': artifact['size_in_bytes'], 'sha256': env['STAGE_SHA256']}:
            raise ValueError('native_stage_archive_changed')
        addon = measure_stage(archive, target, revision, declaration)
    record = {
        'schema': 1, 'repository': env['GITHUB_REPOSITORY'], 'repository_id': run['repository']['id'],
        'workflow_ref': env['GITHUB_WORKFLOW_REF'], 'workflow_sha': env['GITHUB_WORKFLOW_SHA'],
        'run_id': run['id'], 'attempt': run['run_attempt'], 'base': base or None, 'head': head or revision,
        'revision': revision, 'tree': git('rev-parse', revision + '^{tree}').decode().strip(),
        'target': target, 'runner': env['STAGE_RUNNER'], 'recipe_sha256': recipe, 'toolchain': toolchain,
        'artifact_id': artifact['id'], 'archive': snapshot, 'addon': addon,
        'declarations_sha256': hashlib.sha256(declaration).hexdigest(),
    }
    output = Path(sys.argv[1])
    output.write_text(json.dumps(record, sort_keys=True, indent=2) + '\n')
    with Path(env['GITHUB_OUTPUT']).open('a') as outputs:
        print(f"{target}={hashlib.sha256(output.read_bytes()).hexdigest()}", file=outputs)


if __name__ == '__main__':
    main()
