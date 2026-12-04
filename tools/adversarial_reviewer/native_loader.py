"""Describe one historical loader migration using regular blobs in frozen Git trees."""
import hashlib
import json
import os
import re
import subprocess
import tomllib
import unicodedata
from itertools import accumulate
from pathlib import Path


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
REVIEW_RULE = ('tools/adversarial_reviewer/native_loader.py', 'tools/adversarial_reviewer/test_native_loader.py')
RECORD_DIRECTORY = 'tools/adversarial_reviewer/rehearsals/'
RECORD_ROOT = Path(__file__).with_name('rehearsals')
RECORD_PATH = re.compile(re.escape(RECORD_DIRECTORY) + r'[a-f0-9]{64}/(?:' + '|'.join(TARGETS) + r')\.json')

# Each record identifies the Git pair used to derive both the runtime and release recipe digests.
REHEARSED_INPUTS = {
    ('c0436213a603b02c865ae811aed4d9e5399d5c5b513348ded814596dfe66d1ac',
     'e54c2eee51e8fea66c0adeca9f8684176e3b6c385d6a39160895103cf22ba6b4'): {
        'darwin-arm64': '9e92f528083656d4becaceca13cd60275fe5135bb3eee8646639f747fe554b01',
        'linux-arm64': '148fbe292d2ac12984443e6c6c93eb852dee5b57e76619eceb14ddc927500afb',
        'linux-x64': '58b7b833d1751785aae2db46aaa92834f9bd4e92d6858c27f226daf5f8ac35ae',
        'win32-x64': 'ced8ecb15a691b6d05990c738779cf8e270965d7bb062d1587d9e368051204f0',
    },
}

OLD_CALLS = (b"require(join(process.env.SAVIOR_RUNTIME_DIR,'savior.node'))", b"require('../native/index.cjs')")
NEW_CALL = b"require(await runtime_file('savior.node'))"


def checkout_path(path):
    """Compare directory names conservatively across case-insensitive and Win32 checkouts."""
    return unicodedata.normalize('NFC', '/'.join(part.casefold().rstrip(' .') for part in path.split('/')))


def checkout_recipe(source):
    """The complete checkout also binds transitive test, compiler and packaging inputs."""
    if source.excluded:
        return None
    names, recipe, rule = {}, {}, {}
    for path, blob in source.files.items():
        parts = path.split('/')
        for end in range(1, len(parts) + 1):
            name = '/'.join(parts[:end])
            key = checkout_path(name)
            if names.setdefault(key, name) != name or (name != path and name in source.files):
                return None
        # These source-review-only files must agree between both trees. Their
        # hashes cannot enter the recipe whose digest the records contain.
        entries = rule if path in REVIEW_RULE or RECORD_PATH.fullmatch(path) else recipe
        entries[path] = [source.modes[path], blob]
    return recipe, rule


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
    inputs, builds, recipes, rules = {}, {}, {}, {}
    for side, source in sources.items():
        checkout = checkout_recipe(source)
        if checkout is None or any(checkout_path(p) in ('native', 'platforms') for p in source.files):
            return None
        recipes[side], rules[side] = checkout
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
    if rules['old'] != rules['new']:
        return None
    inputs_digest = hashlib.sha256(json.dumps(inputs, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    recipe_digest = hashlib.sha256(json.dumps(recipes, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'repository': REPOSITORY, 'base': old.revision, 'head': new.revision, 'inputs': inputs,
            'input_sha256': inputs_digest, 'builds': builds, 'targets': list(TARGETS),
            'recipe_sha256': recipe_digest, 'recipe_scope': 'complete regular-file checkout, excluding the identical review rule and records',
            'review_rule_files': list(REVIEW_RULE), 'record_directory': RECORD_DIRECTORY,
            'historical_runtime_bytes': 'unknown for both the caller-supplied addon and the generated shim',
            'successor_native_qualification': 'required on the exact approved revision'}


def migration_call(side, path, call):
    if path != BRIDGE or call.type != 'call_expression':
        return False
    return call.text in OLD_CALLS if side == 'old' else side == 'new' and call.text == NEW_CALL


def recorded_revisions(inputs, recipe, pins):
    revisions = set()
    for target in TARGETS:
        data = (RECORD_ROOT / inputs / (target + '.json')).read_bytes()
        if hashlib.sha256(data).hexdigest() != pins[target]:
            return None
        record = json.loads(data)
        if (record['repository'] != REPOSITORY or record['input_sha256'] != inputs
                or record['recipe_sha256'] != recipe or record['result']['target'] != target
                or record['result']['status'] != 'passed'):
            return None
        base, head = record['base'], record['head']
        if not all(re.fullmatch('[a-f0-9]{40}', revision) for revision in (base, head)):
            return None
        revisions.add((base, head))
    return revisions.pop() if len(revisions) == 1 else None


def qualified_migration(candidate):
    from source_graph import git_snapshots
    if candidate is None:
        return None
    inputs, recipe = candidate['input_sha256'], candidate['recipe_sha256']
    pins = REHEARSED_INPUTS.get((inputs, recipe), {})
    if not isinstance(pins, dict) or set(pins) != set(TARGETS):
        return None
    try:
        revisions = recorded_revisions(inputs, recipe, pins)
        if not revisions:
            return None
        base, head = revisions
        measured = git_snapshots(base, head)
        if (measured['old'].revision, measured['new'].revision) != revisions:
            return None
        original = describe_migration(measured)
    except (OSError, ValueError, TypeError, KeyError, subprocess.CalledProcessError):
        return None
    if original is None or (original['input_sha256'], original['recipe_sha256']) != (inputs, recipe):
        return None
    return {**candidate, 'prior_rehearsal_sha256': dict(pins),
            'prior_rehearsal_revisions': {'base': base, 'head': head}}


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
