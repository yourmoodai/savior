"""Use S3 conditional writes for evidence. Cache misses and overwrites are never valid."""

import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

# Isolated CI runs omit the script directory. Load the gate from this checkout only.
sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from version_gate import release_workflow
finally:
    sys.path.pop(0)

TARGETS = ('darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64')
REUSABLE_ARCHIVES = ('detector', 'release', 'development-release', 'compatibility-inventory')


def incomplete_attempt(env):
    message = 'incomplete attempt. re-run all producer jobs together'
    if env.get('GITHUB_WORKFLOW_REF', '').split('@')[0].split('/')[-1] in (
        'qualification.yml', 'compatibility.yml', 'development-release.yml', 'release.yml',
    ):
        message += f". run python3 bin/ci.py release rerun-all {env['GITHUB_RUN_ID']} {env['GITHUB_RUN_ATTEMPT']}"
    return ValueError(message)


def prefix(env):
    run = env.get('SOURCE_RUN') or env['GITHUB_RUN_ID']
    attempt = env.get('SOURCE_ATTEMPT') or env['GITHUB_RUN_ATTEMPT']
    repo = env['GITHUB_REPOSITORY_ID']
    sha = env['GITHUB_SHA']
    if env['GITHUB_REPOSITORY'] != 'yourmoodai/savior':
        raise ValueError('unexpected_repository')
    if not (all(re.fullmatch('[1-9][0-9]*', part) for part in (run, attempt, repo))):
        raise ValueError('invalid_run_scope')
    if not (re.fullmatch('[a-f0-9]{40}', sha)):
        raise ValueError('invalid_revision')
    ref = env['GITHUB_REF']
    if not (
        ref == 'refs/heads/main'
        or ref == 'refs/tags/windows-handoff-' + sha
        or (ref.startswith('refs/tags/') and release_workflow(ref.removeprefix('refs/tags/')))
    ):
        raise ValueError('unsupported_handoff_ref')
    if run != env['GITHUB_RUN_ID']:
        if not (
            env['HANDOFF_OPERATION'] == 'get'
            and env['HANDOFF_NAME'] == 'release'
            and not env['HANDOFF_GROUP']
            and env['GITHUB_REF'] == 'refs/heads/main'
            and env.get('SOURCE_ATTEMPT')
        ):
            raise ValueError('cross_run_handoff_denied')
    elif env['HANDOFF_OPERATION'] == 'get' and env['HANDOFF_NAME'] in REUSABLE_ARCHIVES:
        # Successful producers retain their original outputs on failed-job retries.
        if not env.get('SOURCE_ATTEMPT') or int(attempt) > int(env['GITHUB_RUN_ATTEMPT']):
            raise ValueError('invalid_producer_attempt')
        if not re.fullmatch('[a-f0-9]{64}', env['HANDOFF_DIGEST']):
            raise ValueError('missing_producer_digest')
    elif attempt != env['GITHUB_RUN_ATTEMPT']:
        raise incomplete_attempt(env)
    return f'savior@{repo}/handoff/v1/{sha}/{run}/{attempt}/'


def checksum(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').digest()


def content_id(value):
    return str(int.from_bytes(value[:6], 'big') + 1)


def aws(command, *args):
    result = subprocess.run(
        [
            'aws',
            's3api',
            command,
            '--bucket',
            os.environ['HANDOFF_BUCKET'],
            '--region',
            os.environ['AWS_REGION'],
            '--output',
            'json',
            *args,
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=600,
    )
    return json.loads(result.stdout)


def relative(name):
    path = PurePosixPath(name)
    if not (
        name
        and name != '.'
        and not path.is_absolute()
        and '..' not in path.parts
        and path.as_posix() == name
        and '\\' not in name
        and ':' not in name
    ):
        raise ValueError('unsafe_relative_path')
    return Path(path)


def pack(archive, patterns):
    files = set()
    bases = []
    for pattern in patterns.splitlines():
        relative(pattern)
        for path in Path.cwd().glob(pattern):
            bases.append(path if path.is_dir() else path.parent)
            for entry in path.rglob('*') if path.is_dir() else [path]:
                if entry.is_symlink() or entry.resolve() != entry or not entry.is_relative_to(Path.cwd()):
                    raise ValueError('unsafe_archive_source')
                if entry.is_file():
                    files.add(entry)
    if not files:
        raise ValueError('empty_archive')
    root = Path(os.path.commonpath(bases))
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for entry in sorted(files):
            z.write(entry, entry.relative_to(root).as_posix())


def unpack(archive, destination):
    if not (
        destination.resolve() == destination.absolute() and destination.resolve().is_relative_to(Path.cwd())
    ):
        raise ValueError('unsafe_destination')
    with zipfile.ZipFile(archive) as z:
        if not (0 < len(z.infolist()) <= 100000):
            raise ValueError('invalid_archive_entry_count')
        if sum(info.file_size for info in z.infolist()) > 4 * 1024**3:  # 4 GiB
            raise ValueError('oversized_archive')
        for info in z.infolist():
            path = destination / relative(info.filename)
            if not (path.resolve() == path.absolute() and info.external_attr >> 28 in (0, 8)):
                raise ValueError('unsafe_archive_entry')
            path.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, path.open('xb') as dest:
                shutil.copyfileobj(src, dest)
            if info.external_attr >> 16 & 0o111:
                path.chmod(0o755)


def objects(env):
    name, group = env['HANDOFF_NAME'], env['HANDOFF_GROUP']
    if group == 'targets':
        return list(TARGETS)
    if group == 'evidence':
        return [f'native-evidence-{t}-{env["GITHUB_RUN_ATTEMPT"]}' for t in TARGETS]
    if group == 'acceptance':
        return [
            'acceptance-' + os_name
            for os_name in ('macos-15', 'ubuntu-24.04', 'ubuntu-24.04-arm', 'windows-2022')
        ]
    if group == 'assessments':
        matrix = json.loads(
            subprocess.check_output(
                [
                    'node',
                    'scripts/release/compatibility-inventory.mjs',
                    'matrix',
                    '.cache/compatibility/inventory.json',
                ]
            )
        )
        return [f'compatibility-assessments-{item["target"]}-{item["batch"]}' for item in matrix['include']]
    if group:
        raise ValueError('unknown_handoff_group')
    return [name]


def verify_stage(env, name, sha):
    record = relative(env['HANDOFF_EVIDENCE'])
    if not (record.resolve() == record.absolute() and record.stat().st_size <= 131072):  # 128 KiB
        raise ValueError('unsafe_evidence_file')
    data = record.read_bytes()
    if hashlib.sha256(data).hexdigest() != env['HANDOFF_DIGEST']:
        raise ValueError('native_record_digest_mismatch')
    evidence = json.loads(data)
    if not (
        name in TARGETS
        and evidence['schema'] == 1
        and evidence['target'] == name
        and evidence['revision'] == env['GITHUB_SHA']
        and evidence['repository'] == env['GITHUB_REPOSITORY']
        and str(evidence['repository_id']) == env['GITHUB_REPOSITORY_ID']
        and str(evidence['run_id']) == env['GITHUB_RUN_ID']
        and str(evidence['attempt']) == env['GITHUB_RUN_ATTEMPT']
        and evidence['archive']['sha256'] == sha.hex()
    ):
        raise ValueError('native_stage_evidence_mismatch')


def qualification_sources(env):
    if env.get('GITHUB_WORKFLOW_REF') != 'yourmoodai/savior/.github/workflows/qualification.yml@refs/heads/main':
        raise ValueError('unexpected_qualification_source')
    sources = json.loads(env['HANDOFF_DIGEST'])
    if not isinstance(sources, dict) or set(sources) != set(TARGETS):
        raise ValueError('missing_qualification_target')
    result = {}
    for target, value in sources.items():
        match = re.fullmatch(r'([1-9][0-9]*):([0-9a-f]{64})', value)
        if not match or int(match[1]) > int(env['GITHUB_RUN_ATTEMPT']):
            raise ValueError('invalid_qualification_source')
        result[target] = match.groups()
    return result


def transfer(env, folder):
    namespace = prefix(env)
    op, path, group = env['HANDOFF_OPERATION'], env['HANDOFF_PATH'], env['HANDOFF_GROUP']
    names = objects(env)
    sources = {}
    if op == 'get' and group == 'targets' and env['HANDOFF_DIGEST']:
        sources = qualification_sources(env)
    if not (names and len(names) == len(set(names)) and not (group and env['HANDOFF_NAME'])):
        raise ValueError('ambiguous_handoff_names')
    for name in names:
        if not (re.fullmatch('[A-Za-z0-9][A-Za-z0-9_.-]{0,160}', name)):
            raise ValueError('invalid_handoff_name')
        # Change only the attempt within this validated repository, revision and run.
        location, expected = namespace, env['HANDOFF_DIGEST']
        if sources:
            attempt, expected = sources[name]
            location = namespace.rsplit('/', 2)[0] + '/' + attempt + '/'
        key = location + name + '.zip'
        archive = folder / (name + '.zip')
        if op == 'put':
            if group:
                raise ValueError('group_write_denied')
            pack(archive, path)
            sha = checksum(archive)
            encoded = base64.b64encode(sha).decode()
            result = aws(
                'put-object',
                '--key',
                key,
                '--body',
                str(archive),
                '--if-none-match',
                '*',
                '--checksum-sha256',
                encoded,
            )
            if not (
                result.get('ChecksumSHA256') == encoded and result.get('ServerSideEncryption') == 'aws:kms'
            ):
                raise ValueError('s3_write_validation_failed')
            with open(env['GITHUB_OUTPUT'], 'a') as output:
                print('id=' + content_id(sha), 'digest=' + sha.hex(), sep='\n', file=output)
            continue
        if op not in ('get', 'archive', 'stage'):
            raise ValueError('invalid_handoff_operation')
        try:
            result = aws('get-object', '--key', key, '--checksum-mode', 'ENABLED', str(archive))
        except subprocess.CalledProcessError as error:
            if (group or name not in REUSABLE_ARCHIVES) and b'NoSuchKey' in (error.stderr or b''):
                raise incomplete_attempt(env) from None
            raise
        sha = checksum(archive)
        if not (
            result.get('ChecksumSHA256') == base64.b64encode(sha).decode()
            and result.get('ServerSideEncryption') == 'aws:kms'
        ):
            raise ValueError('s3_read_validation_failed')
        if op == 'stage':
            if group:
                raise ValueError('group_stage_denied')
            verify_stage(env, name, sha)
        elif (
            env['HANDOFF_DIGEST']
            or op == 'archive'
            or name.startswith('verified-windows-')
            or name == 'apple-stapled-bundle'
        ):
            if sha.hex() != expected:
                raise ValueError('archive_digest_mismatch')
        destination = relative(path)
        if op == 'archive':
            if not (
                not group and not destination.exists() and destination.absolute() == destination.resolve()
            ):
                raise ValueError('unsafe_archive_destination')
            shutil.move(archive, destination)
        else:
            unpack(archive, destination / name if group and group != 'acceptance' else destination)
        archive.unlink(missing_ok=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        transfer(os.environ, Path(tmp))
