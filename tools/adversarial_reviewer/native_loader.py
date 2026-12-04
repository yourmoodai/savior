"""Describe one historical loader migration using regular blobs in frozen Git trees."""
import hashlib
import json
import os
import subprocess
import tomllib
import unicodedata
from itertools import accumulate


BRIDGE = 'bridge/cli.mjs'
OLD_BRIDGE = '1acd3331d47861eb888705c80d3ea7bf2a640e48'
SUPERSEDED_BRIDGE = 'f4fdf759f638b8da60dd3a3d456a0b7a32c82923'
REPLACEMENT = {
    BRIDGE: '50c39f20c8ed6d232774326edf1a2e0bce7209c5',
    'bridge/runtime.mjs': 'e4951ad4886a3cd4b2d1446cfac4be9c0055d7ff',
    'bridge/bootstrap.mjs': 'fa1d0e0cd4aa475e5ddda6fdd352301f419da51d',
    'bridge/development.mjs': '5e4be360ff1754184aee7edc3a1a8ca6b3782671',
    'bridge/directories.mjs': 'f5a84c77723657ee47f75bfc7672f0f49521c50e',
    'scripts/record-development-addon.mjs': '57945b7b0c159f093b68d568721c77dfef8dddc2',
}
RECIPE = ('Cargo.toml', 'Cargo.lock', 'package.json', 'package-lock.json', 'rust-toolchain.toml',
          'bridge/bootstrap.mjs', 'bridge/directories.mjs',
          '.github/actions/release-build/action.yml', '.github/workflows/qualification.yml',
          '.github/workflows/native-stage.yml', 'scripts/release/native_evidence.py',
          'scripts/release/package.py', 'scripts/test-bootstrap-runtime.mjs',
          'crates/node/Cargo.toml', 'crates/core/Cargo.toml', 'crates/review/Cargo.toml',
          'crates/node/api-v1.d.ts', 'crates/cli/Cargo.toml', 'scripts/release/node-linux-arm64.sha256',
          'models/catalog.json', 'policies/anthropic-model-abuse.json', 'docs/assets/savior.svg')
RUST_ROOTS = ('crates/node/src/lib.rs', 'crates/node/src/decision.rs',
              'crates/node/build.rs', 'crates/core/build.rs')
NATIVE_TREES = ('crates/node/', 'crates/core/', 'crates/review/', 'crates/cli/',
                'bridge/', 'hooks/', 'src/', 'models/', '.claude-plugin/', 'inspector/',
                '.cargo/', '.github/actions/release-build/')
TARGETS = ('darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64')
REPOSITORY = 'yourmoodai/savior'
OLD_CALLS = (b"require(join(process.env.SAVIOR_RUNTIME_DIR,'savior.node'))", b"require('../native/index.cjs')")
NEW_CALL = b"require(await runtime_file('savior.node'))"


def checkout_path(path):
    """Compare directory names conservatively across case-insensitive and Win32 checkouts."""
    return unicodedata.normalize('NFC', '/'.join(part.casefold().rstrip(' .') for part in path.split('/')))


def unambiguous_checkout(source):
    """An ambiguous checkout cannot identify the source loaded at a reviewed path."""
    if source.excluded:
        return False
    names = {}
    for path in source.files:
        parts = path.split('/')
        for end in range(1, len(parts) + 1):
            name = '/'.join(parts[:end])
            key = checkout_path(name)
            if names.setdefault(key, name) != name or (name != path and name in source.files):
                return False
    return True


def repository_matches():
    if os.environ.get('GITHUB_REPOSITORY', REPOSITORY) != REPOSITORY:
        return False
    origin = subprocess.run(['git', 'remote', 'get-url', 'origin'], capture_output=True, text=True)
    return origin.returncode == 0 and origin.stdout.strip().removesuffix('.git') in (
        'https://github.com/'+REPOSITORY, 'git@github.com:'+REPOSITORY, 'ssh://git@github.com/'+REPOSITORY)


def build_contract(source):
    package = json.loads(source.read('package.json'))
    generator = json.loads(source.read('package-lock.json'))['packages']['node_modules/@napi-rs/cli']
    crate = tomllib.loads(source.read('crates/node/Cargo.toml'))
    lock = tomllib.loads(source.read('Cargo.lock'))
    rust_packages = ('savior-node', 'savior', 'savior-review', 'napi', 'napi-derive', 'napi-build')
    return {'build': package['scripts']['build'], 'napi_targets': package['napi']['targets'],
            'crate': crate['package']['name'], 'crate_type': crate['lib']['crate-type'],
            'node_api': crate['dependencies']['napi'], 'declarations': 'crates/node/api-v1.d.ts',
            'generator': {key: generator[key] for key in ('version', 'integrity', 'resolved')},
            'rust_packages': [{key: entry[key] for key in ('name', 'version', 'source', 'checksum') if key in entry}
                              for entry in lock['package'] if entry['name'] in rust_packages]}


def describe_migration(sources):
    old, new = sources['old'], sources['new']
    if (old.files.get(BRIDGE) != OLD_BRIDGE or old.modes.get(BRIDGE) != '100644'
            or any(checkout_path(p).split('/', 1)[0] == 'native'
                   for paths in (old.files, old.excluded) for p in paths)
            or any(new.files.get(p) != blob or new.modes.get(p) != '100644' for p, blob in REPLACEMENT.items())
            or sum(blob == OLD_BRIDGE for blob in old.files.values()) != 1
            or OLD_BRIDGE in new.files.values()
            or sum(blob == REPLACEMENT[BRIDGE] for blob in new.files.values()) != 1
            or not repository_matches()):
        return None
    inputs, builds = {}, {}
    for side, source in sources.items():
        if not unambiguous_checkout(source) or any(checkout_path(p) in ('native', 'platforms') for p in source.files):
            return None
        paths = set(RECIPE) | set(RUST_ROOTS) | {BRIDGE}
        if side == 'new':
            paths.update(REPLACEMENT)
        paths.update(path for path in source.files if checkout_path(path).startswith(NATIVE_TREES)
                     or checkout_path(path) == '.npmrc')
        if not paths <= source.files.keys():
            return None
        inputs[side] = {path: [source.modes[path], source.files[path]] for path in sorted(paths)}
        try:
            builds[side] = build_contract(source)
        except (KeyError, TypeError, ValueError):
            return None
    inputs_digest = hashlib.sha256(json.dumps(inputs, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'repository': REPOSITORY, 'base': old.revision, 'head': new.revision, 'inputs': inputs,
            'input_sha256': inputs_digest, 'builds': builds, 'targets': list(TARGETS),
            'historical_runtime_bytes': 'unknown for both the caller-supplied addon and the generated shim',
            'successor_native_qualification': 'required on the current PR merge revision for readiness'}


def migration_call(side, path, call):
    if path != BRIDGE or call.type != 'call_expression':
        return False
    return call.text in OLD_CALLS if side == 'old' else side == 'new' and call.text == NEW_CALL


def local_handoff(sources):
    """Send the App complete input files. The contract binds both locks and names the toolchain packages."""
    if sources['old'].files.get(BRIDGE) != OLD_BRIDGE:
        return None
    successor = sources['new'].files.get(BRIDGE)
    if successor == SUPERSEDED_BRIDGE:
        return {'blocked': 'superseded native loader is outside the reviewed migration'}
    if successor != REPLACEMENT[BRIDGE]:
        return None
    contract = describe_migration(sources)
    if not contract:
        return {'blocked': 'native loader migration lacks verified source inputs'}
    return {'contract': contract, 'sources': [[side, path] for side, files in contract['inputs'].items()
                                              for path in files if path not in ('Cargo.lock', 'package-lock.json')]}


def limitation_locations(items, sources):
    """Keep every uncertain call addressable without repeating expressions already in the packet."""
    calls = {}
    for item in items:
        kind = 'callback' if item['reason'].startswith('injected') else 'receiver'
        calls.setdefault((item['side'], item['path']), set()).add((kind, item['line'], item['expression']))
    locations = []
    for (side, path), entries in sorted(calls.items()):
        text = sources[side].read(path)
        starts = [0, *accumulate(len(line) for line in text.splitlines(keepends=True))]
        groups = {}
        for kind, line, expression in sorted(entries):
            spans = groups.setdefault(kind, [])
            if not 1 <= line <= len(starts):
                raise ValueError('native call location outside frozen source')
            begin = starts[line-1]
            end = starts[line] if line < len(starts) else len(text)
            position = text.find(expression, begin, end + len(expression) - 1)
            if not expression or position < begin or position >= end:
                spans.append([line, expression])
                continue
            while begin <= position < end:
                spans.append([line, position-begin+1, len(expression)])
                position = text.find(expression, position+1, end+len(expression)-1)
        locations.append([side, path, groups])
    return json.dumps(locations, separators=(',', ':'))
