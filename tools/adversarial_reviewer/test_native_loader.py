"""Check the boundaries of the historical loader rule with frozen Git-shaped fixtures."""
import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import native_loader
import local_native_packet
from bedrock_client import estimate_input_units
from review_plan import pack, PlanningError, restore
from source_graph import digest, GitSnapshot, Graph
from source_context import source_context
from test_source_graph import difference, messages


class RehearsalRecordsTests(unittest.TestCase):
    def test_trusted_digests_match_the_four_recorded_target_runs(self):
        root = Path(__file__).with_name('rehearsals')
        self.assertEqual({p.name for p in root.iterdir()}, {inputs for inputs, _ in native_loader.REHEARSED_INPUTS})
        checks = {'signed_rewrite', 'live_observation', 'alternate_directory', 'substituted_bytes',
                  'replayed_receipt', 'foreign_target_inventory'}
        for (inputs, recipe), pins in native_loader.REHEARSED_INPUTS.items():
            self.assertRegex(recipe, r'^[a-f0-9]{64}$')
            directory = root / inputs
            files = {p.stem: p for p in directory.glob('*.json')}
            self.assertEqual(set(files), set(native_loader.TARGETS))
            self.assertEqual(set(files), set(pins))
            revisions = set()
            for target, path in files.items():
                with self.subTest(target=target):
                    data = path.read_bytes()
                    self.assertEqual(hashlib.sha256(data).hexdigest(), pins[target])
                    record = json.loads(data)
                    self.assertEqual(record['repository'], native_loader.REPOSITORY)
                    self.assertEqual(record['input_sha256'], inputs)
                    self.assertEqual(record['recipe_sha256'], recipe)
                    original = dict(record)
                    original.pop('recipe_sha256')
                    observed = original.pop('original_record_sha256')
                    encoded = (json.dumps(original, sort_keys=True, indent=2) + '\n').encode()
                    self.assertEqual(hashlib.sha256(encoded).hexdigest(), observed)
                    for field in ('base', 'head'):
                        self.assertRegex(record[field], r'^[a-f0-9]{40}$')
                    revisions.add((record['base'], record['head']))
                    result = record['result']
                    self.assertEqual((result['target'], result['status'], result['downloads']), (target, 'passed', 3))
                    self.assertRegex(result['addon_sha256'], r'^[a-f0-9]{64}$')
                    self.assertEqual(set(result['checks']), checks)
            self.assertEqual(len(revisions), 1)


def snapshot(files):
    blobs = {}
    for path, text in files.items():
        data = text.encode()
        blobs[path] = hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
    revision = hashlib.sha1(str(sorted(blobs.items())).encode()).hexdigest()
    result = GitSnapshot(revision, blobs, dict.fromkeys(files, '100644'))
    result.cache.update(files)
    return result


class NativeMigrationTests(unittest.TestCase):
    def setUp(self):
        self.old = dict.fromkeys(native_loader.RECIPE, '{}')
        self.old.update({
            'package.json':'{"scripts":{"build":"napi build"},"napi":{"targets":["test"]}}',
            'package-lock.json':'{"packages":{"node_modules/@napi-rs/cli":{"version":"1","integrity":"test","resolved":"fixture"}}}',
            'crates/node/Cargo.toml':'[package]\nname = "savior-node"\n[lib]\ncrate-type = ["cdylib"]\n[dependencies]\nnapi = { features = ["napi8"] }\n',
            'Cargo.lock':'[[package]]\nname = "savior-node"\nversion = "0.1.0"\n',
        })
        self.old.update(dict.fromkeys(native_loader.RUST_ROOTS, 'pub fn native_entry() {}'))
        self.old[native_loader.BRIDGE] = ("function load() { return process.env.SAVIOR_RUNTIME_DIR ? "
            "require(join(process.env.SAVIOR_RUNTIME_DIR,'savior.node')) : require('../native/index.cjs'); }\n")
        self.new = dict(self.old)
        self.new.update(dict.fromkeys(native_loader.REPLACEMENT, 'export const checked = true;\n'))
        self.new[native_loader.BRIDGE] = ("import { runtime_file } from './runtime.mjs';\n"
            "async function load() { return require(await runtime_file('savior.node')); }\n")
        self.new['bridge/runtime.mjs'] = 'export function runtime_file(name) { return name; }\n'
        old, new = snapshot(self.old), snapshot(self.new)
        self.enterContext(patch.object(native_loader, 'OLD_BRIDGE', old.files[native_loader.BRIDGE]))
        self.enterContext(patch.dict(native_loader.REPLACEMENT, {p:new.files[p] for p in native_loader.REPLACEMENT}))
        self.enterContext(patch.object(native_loader, 'repository_matches', return_value=True))
        self.record_root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(native_loader, 'RECORD_ROOT', self.record_root))
        self.measured = {}
        self.lookup = self.enterContext(patch('source_graph.git_snapshots',
                                             side_effect=lambda base, head: self.measured[base, head]))

    def sources(self):
        return {'old': snapshot(self.old), 'new': snapshot(self.new)}

    def rehearsals(self, contract):
        identity = contract['input_sha256'], contract['recipe_sha256']
        self.measured[contract['base'], contract['head']] = self.sources()
        directory = self.record_root / contract['input_sha256']
        directory.mkdir(exist_ok=True)
        pins = {}
        for target in native_loader.TARGETS:
            record = {k: contract[k] for k in ('repository', 'base', 'head', 'input_sha256', 'recipe_sha256')}
            record['result'] = {'target': target, 'status': 'passed'}
            data = json.dumps(record).encode()
            (directory / (target + '.json')).write_bytes(data)
            pins[target] = hashlib.sha256(data).hexdigest()
        return {identity: pins}

    def test_recompute_both_digests_from_the_recorded_trees_before_admission(self):
        observed = native_loader.describe_migration(self.sources())
        for field in ('input_sha256', 'recipe_sha256'):
            with self.subTest(field=field):
                claimed = {**observed, field: 'a'*64}
                with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(claimed)):
                    self.assertIsNone(native_loader.qualified_migration(claimed))
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(observed)):
            candidate = {**observed, 'base': '1'*40, 'head': '2'*40}
            admitted = native_loader.qualified_migration(candidate)
            self.assertEqual(admitted['prior_rehearsal_revisions'],
                             {'base': observed['base'], 'head': observed['head']})
            self.lookup.assert_called_with(observed['base'], observed['head'])
            self.lookup.side_effect = subprocess.CalledProcessError(128, 'git')
            self.assertIsNone(native_loader.qualified_migration(observed))

    def test_inconsistent_revisions_and_unpinned_record_bytes_block_admission(self):
        observed = native_loader.describe_migration(self.sources())
        inputs, recipe = observed['input_sha256'], observed['recipe_sha256']
        enrollment = self.rehearsals(observed)
        target = 'linux-x64'
        path = self.record_root / inputs / (target + '.json')
        record = json.loads(path.read_bytes())
        with patch.dict(native_loader.REHEARSED_INPUTS, enrollment):
            record['base'] = 'f'*40
            data = json.dumps(record).encode()
            path.write_bytes(data)
            self.assertIsNone(native_loader.qualified_migration(observed))
            enrollment[inputs, recipe][target] = hashlib.sha256(data).hexdigest()
            self.assertIsNone(native_loader.qualified_migration(observed))
            self.lookup.assert_not_called()

    def test_recorded_base_must_be_the_commit_read_from_git(self):
        observed = native_loader.describe_migration(self.sources())
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(observed)):
            self.measured[observed['base'], observed['head']]['old'].revision = '0'*40
            self.assertIsNone(native_loader.qualified_migration(observed))

    def test_abstains_for_changed_historical_bytes_mode_path_repository_or_replacement(self):
        bridge = native_loader.BRIDGE
        for side, path, replacement in (
            ('old', bridge, self.old[bridge]+'// changed'), ('old', bridge, None),
            ('old', 'bridge/copy.mjs', self.old[bridge]), ('new', 'bridge/copied.mjs', self.old[bridge]),
            ('new', 'bridge/renamed.mjs', self.new[bridge]), ('new', bridge, self.old[bridge]),
            ('new', 'bridge/runtime.mjs', 'export const directory = process.env.SAVIOR_RUNTIME_DIR;'),
            ('new', 'bridge/development.mjs', None), ('new', 'scripts/record-development-addon.mjs', None)
        ):
            files = dict(self.old if side == 'old' else self.new)
            if replacement is None:
                del files[path]
            else:
                files[path] = replacement
            with self.subTest(side=side, path=path):
                self.assertIsNone(native_loader.describe_migration({**self.sources(), side:snapshot(files)}))
        sources = self.sources()
        sources['old'].modes[bridge] = '100755'
        self.assertIsNone(native_loader.describe_migration(sources))
        with patch.object(native_loader, 'repository_matches', return_value=False):
            self.assertIsNone(native_loader.describe_migration(self.sources()))

    def test_rehearsed_inputs_cover_both_sides_and_leave_other_loads_unresolved(self):
        self.new['bridge/other.mjs'] = "export function other() { return require('../missing.cjs'); }\n"
        sources = self.sources()
        contract = native_loader.describe_migration(sources)
        graph = Graph(sources)
        self.assertIsNone(graph.migration)
        self.assertTrue(graph.closure(graph.module('old', native_loader.BRIDGE))[1])
        incomplete = self.rehearsals(contract)
        del incomplete[contract['input_sha256'], contract['recipe_sha256']]['win32-x64']
        with patch.dict(native_loader.REHEARSED_INPUTS, incomplete):
            self.assertIsNone(Graph(sources).migration)
            self.assertIn('blocked', native_loader.local_handoff(sources))
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(contract)):
            graph = Graph(sources)
            self.assertIsNotNone(graph.migration)
            for side in sources:
                with self.subTest(side=side):
                    selected, issues = graph.closure(graph.module(side, native_loader.BRIDGE))
                    self.assertFalse(issues, issues)
                    context = source_context(graph, selected)
                    for text in (self.old[native_loader.BRIDGE], self.new[native_loader.BRIDGE], 'pub fn native_entry'):
                        self.assertIn(text, context)
            _, issues = graph.closure(graph.module('new', 'bridge/other.mjs'))
            self.assertTrue(any('missing.cjs' in issue for issue in issues))
            self.new['crates/core/build.rs'] += '\n// revised build input\n'
            self.assertIsNone(Graph(self.sources()).migration)

    def test_frozen_review_discloses_unknown_old_bytes_and_pending_native_qualification(self):
        sources = self.sources()
        contract = native_loader.describe_migration(sources)
        bridge = native_loader.BRIDGE
        diff = difference({bridge:self.old[bridge]}, {bridge:self.new[bridge]})
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(contract)):
            plan = pack(diff, estimate_input_units, messages, sources, 'adaptive')['review_plan']
            restore(plan, diff, sources)
            chunk = next(c for c in plan['chunks'] if c['native_loader_migration'])
            handoff = native_loader.local_handoff(sources)
            self.assertEqual(handoff['contract'], chunk['native_loader_migration'])
            for side in sources:
                for path in (bridge, *native_loader.RUST_ROOTS):
                    self.assertIn([side,path], handoff['sources'])
            for text in (contract['historical_runtime_bytes'], contract['successor_native_qualification'],
                         self.old[bridge], self.new[bridge]):
                self.assertIn(text, chunk['support'])
            chunk['native_loader_migration'] = None
            plan['digest'] = digest({k:v for k,v in plan.items() if k != 'digest'})
            with self.assertRaisesRegex(PlanningError, 'native loader migration evidence changed'):
                restore(plan, diff, sources)

    def test_installed_runtime_changes_invalidate_rehearsals(self):
        original = native_loader.describe_migration(self.sources())
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(original)):
            for path in ('crates/cli/src/installed.rs', 'inspector/app.js', 'bridge/review.mjs',
                         'scripts/release/node-linux-arm64.sha256', 'models/catalog.json',
                         'policies/anthropic-model-abuse.json', 'docs/assets/savior.svg',
                         'hooks/register.tsx', 'src/protocol.ts', '.claude-plugin/plugin.json'):
                with self.subTest(path=path):
                    files = {**self.new, path: 'changed packaged input'}
                    changed = native_loader.describe_migration({**self.sources(), 'new': snapshot(files)})
                    self.assertNotEqual(original['input_sha256'], changed['input_sha256'])
                    self.assertIsNone(native_loader.qualified_migration(changed))

    def test_a_tracked_historical_shim_cannot_be_classified_as_unknown(self):
        for path in ('native', 'native/index.cjs', 'Native/index.cjs', 'NATIVE',
                     'native/index.cjs/index.js', 'native/index.cjs.js'):
            with self.subTest(path=path):
                files = {**self.old, path: 'module.exports = {}'}
                self.assertIsNone(native_loader.describe_migration({**self.sources(), 'old': snapshot(files)}))
                sources = self.sources()
                sources['old'].excluded = frozenset({path})
                self.assertIsNone(native_loader.describe_migration(sources))

    def test_a_changed_release_recipe_invalidates_unchanged_record_files(self):
        original = native_loader.describe_migration(self.sources())
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(original)):
            for side, files in (('old', self.old), ('new', self.new)):
                for path in ('scripts/release/measure.py', 'scripts/release/macos_bundle.py',
                             '.github/actions/model-cache/action.yml'):
                    with self.subTest(side=side, path=path):
                        changed_files = {**files, path: 'different recipe bytes'}
                        changed = native_loader.describe_migration({**self.sources(), side: snapshot(changed_files)})
                        self.assertEqual(original['input_sha256'], changed['input_sha256'])
                        self.assertNotEqual(original['recipe_sha256'], changed['recipe_sha256'])
                        self.assertIsNone(native_loader.qualified_migration(changed))

    def test_a_file_cannot_occupy_a_recipe_directory(self):
        for path in ('native', 'Native', 'native.', '.github', 'platforms'):
            with self.subTest(path=path):
                files = {**self.new, path: 'file occupying a required directory'}
                self.assertIsNone(native_loader.describe_migration({**self.sources(), 'new': snapshot(files)}))

    def test_checkout_attributes_and_workspace_manifests_are_part_of_the_recipe(self):
        observed = ('.gitattributes', 'tools/fixtures/.gitattributes', 'crates/lab/Cargo.toml',
                    'crates/network/Cargo.toml', 'tools/commit_check/Cargo.toml', 'tests/review-pilot.spec.mjs',
                    'tsconfig.json', 'tsconfig.plugin.json', 'tools/adversarial_reviewer/pilot.cjs',
                    'tools/adversarial_reviewer/rehearsals/helper.py')
        self.old.update(dict.fromkeys(observed, 'original'))
        self.new.update(dict.fromkeys(observed, 'original'))
        contract = native_loader.describe_migration(self.sources())
        with patch.dict(native_loader.REHEARSED_INPUTS, self.rehearsals(contract)):
            for side, files in (('old', self.old), ('new', self.new)):
                for path in observed:
                    for value in ('changed', None):
                        with self.subTest(side=side, path=path, value=value):
                            edited = dict(files)
                            if value is None:
                                del edited[path]
                            else:
                                edited[path] = value
                            changed = native_loader.describe_migration({**self.sources(), side: snapshot(edited)})
                            self.assertNotEqual(changed['recipe_sha256'], contract['recipe_sha256'])
                            self.assertIsNone(native_loader.qualified_migration(changed))

    def test_ambiguous_checkout_names_block_the_migration_on_either_side(self):
        for side, files in (('old', self.old), ('new', self.new)):
            for path in ('PACKAGE.JSON', 'package.json.', 'CrAtEs/other.txt', 'pAckage.json/entry.js'):
                with self.subTest(side=side, path=path):
                    alias = snapshot({**files, path: 'case alias'})
                    self.assertIsNone(native_loader.describe_migration({**self.sources(), side: alias}))
                    source = self.sources()
                    source[side].excluded = frozenset({path})
                    self.assertIsNone(native_loader.describe_migration(source))

    def test_migration_cannot_change_the_reviewer_or_its_records(self):
        for path in ('tools/adversarial_reviewer/native_loader.py', 'tools/adversarial_reviewer/test_native_loader.py',
                     'tools/adversarial_reviewer/rehearsals/' + 'a'*64 + '/linux-x64.json'):
            with self.subTest(path=path):
                old = snapshot({**self.old, path: 'trusted'})
                new = snapshot({**self.new, path: 'trusted'})
                self.assertIsNotNone(native_loader.describe_migration({'old': old, 'new': new}))
                new = snapshot({**self.new, path: 'changed by migration'})
                self.assertIsNone(native_loader.describe_migration({'old': old, 'new': new}))

    def test_superseded_bridge_keeps_its_local_rehearsal_block(self):
        sources = self.sources()
        sources['new'].files[native_loader.BRIDGE] = 'f4fdf759f638b8da60dd3a3d456a0b7a32c82923'
        self.assertIsNone(native_loader.describe_migration(sources))
        self.assertIn('blocked', native_loader.local_handoff(sources))

    def test_excluded_packaged_paths_block_the_handoff(self):
        for path in ('hooks', 'src', '.claude-plugin', 'bridge', 'inspector', 'models', 'crates/cli',
                     'hooks/register.tsx', 'scripts/release/measure.py', '.github', '.github/actions', 'native'):
            with self.subTest(path=path):
                sources = self.sources()
                sources['new'].excluded = frozenset({path})
                self.assertIsNone(native_loader.describe_migration(sources))

    def test_locations_recover_unicode_multiline_calls_and_keep_unmatched_expressions(self):
        text = 'π call(first); call(first)\nβ second(\n  arg)\n'
        sources = {'new': snapshot({'bridge/example.mjs':text})}
        items = [{'side':'new', 'path':'bridge/example.mjs', 'line':line, 'expression':expr, 'reason':reason}
                 for line, expr, reason in ((1, 'call(first)', 'receiver'), (2, 'second(\n  arg)', 'receiver'),
                                            (1, 'generated()', 'injected callback'))]
        side, path, calls = json.loads(native_loader.limitation_locations(items, sources))[0]
        self.assertEqual((side, path), ('new', 'bridge/example.mjs'))
        self.assertEqual(calls['callback'], [[1, 'generated()']])
        self.assertEqual(calls['receiver'], [[1, 3, 11], [1, 16, 11], [2, 3, 14]])

    def test_local_entry_point_returns_a_blocked_packet_before_qualification(self):
        sources = self.sources()
        base, head = sources['old'].revision, sources['new'].revision
        with patch.object(local_native_packet, 'git_snapshots', return_value=sources):
            self.assertIn('blocked',local_native_packet.packet_for(base,head))
            with self.assertRaisesRegex(ValueError, 'revision changed'):
                local_native_packet.packet_for(head,base)
