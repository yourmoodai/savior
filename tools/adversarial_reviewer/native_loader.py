"""Describe one historical loader migration using regular blobs in frozen Git trees."""
import hashlib
import json
import os
import re
import subprocess
import tomllib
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
RECIPE_TREES = ('scripts/', '.github/actions/', 'platforms/', 'native/', 'crates/', 'tools/commit_check/')
RECIPE_FILENAMES = ('.gitattributes', 'cargo.toml')

# Each record identifies the Git pair used to derive both the runtime and release recipe digests.
REHEARSED_INPUTS = {
    ('c0436213a603b02c865ae811aed4d9e5399d5c5b513348ded814596dfe66d1ac',
     '6b1df8efda7a806300b13de102dcd13acd15b91ecfd08eaf447422d9967590c4'): {
        'darwin-arm64': 'fed5b68b9716e198f5b1f5672cb8d4bc004ab80ccd1bf1966673fd669de80b09',
        'linux-arm64': '62bb242450fe923146f2e8f2e1e552d023e2d099ceae2a17523280701547c186',
        'linux-x64': 'fd46a1558a9f7981782e2351bc3b69ebf42fe911e26467e5226e04a2382e5aae',
        'win32-x64': '77b9a30d40be8fddc23dd61c5f1421fa357dc6e49dc5622ec2ca723ebe30d8e9',
    },
}

OLD_CALLS = (b"require(join(process.env.SAVIOR_RUNTIME_DIR,'savior.node'))", b"require('../native/index.cjs')")
NEW_CALL = b"require(await runtime_file('savior.node'))"


def checkout_path(path):
    """Compare directory names conservatively across case-insensitive and Win32 checkouts."""
    return '/'.join(part.casefold().rstrip(' .') for part in path.split('/'))


def occupies_recipe_directory(path):
    directory = checkout_path(path) + '/'
    return any(root.startswith(directory) for root in RECIPE_TREES)


def recipe_input(path):
    name = checkout_path(path)
    return name.startswith(RECIPE_TREES) or name.rsplit('/', 1)[-1] in RECIPE_FILENAMES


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
    inputs, builds, recipes = {}, {}, {}
    for side, source in sources.items():
        if any(occupies_recipe_directory(path) for path in source.files):
            return None
        paths = set(RECIPE) | set(RUST_ROOTS) | {BRIDGE}
        if side == 'new':
            paths.update(REPLACEMENT)
        paths.update(path for path in source.files if checkout_path(path).startswith(NATIVE_TREES)
                     or checkout_path(path) == '.npmrc')
        if (not paths <= source.files.keys()
                or any((checkout_path(path) + '/').startswith(NATIVE_TREES + RECIPE_TREES)
                       or occupies_recipe_directory(path) or recipe_input(path)
                       or path in paths or checkout_path(path) == '.npmrc'
                       for path in source.excluded)):
            return None
        inputs[side] = {path: [source.modes[path], source.files[path]] for path in sorted(paths)}
        recipes[side] = {path: [source.modes[path], blob] for path, blob in source.files.items()
                         if recipe_input(path)}
        try:
            builds[side] = build_contract(source)
        except (KeyError, TypeError, ValueError):
            return None
    inputs_digest = hashlib.sha256(json.dumps(inputs, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    recipe_digest = hashlib.sha256(json.dumps(recipes, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'repository': REPOSITORY, 'base': old.revision, 'head': new.revision, 'inputs': inputs,
            'input_sha256': inputs_digest, 'builds': builds, 'targets': list(TARGETS),
            'recipe_sha256': recipe_digest, 'recipe_trees': list(RECIPE_TREES),
            'recipe_filenames': list(RECIPE_FILENAMES),
            'historical_runtime_bytes': 'unknown for both the caller-supplied addon and the generated shim',
            'successor_native_qualification': 'required on the exact approved revision'}


def migration_call(side, path, call):
    if path != BRIDGE or call.type != 'call_expression':
        return False
    return call.text in OLD_CALLS if side == 'old' else side == 'new' and call.text == NEW_CALL


def qualified_migration(candidate):
    if candidate is None:
        return None
    records = REHEARSED_INPUTS.get((candidate['input_sha256'], candidate['recipe_sha256']), {})
    if (isinstance(records, dict) and set(records) == set(TARGETS)
            and all(isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) for value in records.values())):
        return {**candidate, 'prior_rehearsal_sha256': dict(records)}
    return None


def local_handoff(sources):
    """Send the App complete input files. The contract binds both locks and names the toolchain packages."""
    if sources['old'].files.get(BRIDGE) != OLD_BRIDGE:
        return None
    successor = sources['new'].files.get(BRIDGE)
    if successor == SUPERSEDED_BRIDGE:
        return {'blocked': 'superseded native loader has no approved rehearsals'}
    if successor != REPLACEMENT[BRIDGE]:
        return None
    contract = qualified_migration(describe_migration(sources))
    if not contract:
        return {'blocked': 'native loader migration requires verified inputs and all four target rehearsals'}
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
