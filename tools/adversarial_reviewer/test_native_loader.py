"""Check the boundaries of the historical loader rule with frozen Git-shaped fixtures."""
import hashlib
import json
import unittest
from unittest.mock import patch

import native_loader
import local_native_packet
from bedrock_client import estimate_input_units
from review_plan import pack, PlanningError, restore
from source_graph import digest, GitSnapshot, Graph
from source_context import source_context
from test_source_graph import difference, messages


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

    def sources(self):
        return {'old': snapshot(self.old), 'new': snapshot(self.new)}

    def test_source_review_needs_only_the_candidate_trees(self):
        self.new['README.md'] = 'Documentation changed after the rehearsal.'
        sources = self.sources()
        graph = Graph(sources)
        self.assertIsNotNone(graph.migration)
        with patch.object(local_native_packet, 'git_snapshots', return_value=sources) as lookup:
            handoff = local_native_packet.packet_for(sources['old'].revision, sources['new'].revision)
            lookup.assert_called_once_with(sources['old'].revision, sources['new'].revision)
        self.assertEqual(handoff['contract'], graph.migration)
        self.assertNotIn('prior_rehearsal_sha256', graph.migration)
        self.assertIn('required', graph.migration['successor_native_qualification'])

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

    def test_both_loaders_are_reviewed_and_other_loads_stay_unresolved(self):
        self.new['bridge/other.mjs'] = "export function other() { return require('../missing.cjs'); }\n"
        sources = self.sources()
        graph = Graph(sources)
        for side in sources:
            with self.subTest(side=side):
                selected, issues = graph.closure(graph.module(side, native_loader.BRIDGE))
                self.assertFalse(issues, issues)
                context = source_context(graph, selected)
                for text in (self.old[native_loader.BRIDGE], self.new[native_loader.BRIDGE], 'pub fn native_entry'):
                    self.assertIn(text, context)
        _, issues = graph.closure(graph.module('new', 'bridge/other.mjs'))
        self.assertTrue(any('missing.cjs' in issue for issue in issues))

    def test_frozen_review_discloses_unknown_old_bytes_and_pending_native_qualification(self):
        sources = self.sources()
        contract = native_loader.describe_migration(sources)
        bridge = native_loader.BRIDGE
        diff = difference({bridge:self.old[bridge]}, {bridge:self.new[bridge]})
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

    def test_changed_runtime_inputs_are_visible_in_the_candidate_evidence(self):
        original = native_loader.describe_migration(self.sources())
        for path in ('crates/cli/src/installed.rs', 'inspector/app.js', 'bridge/review.mjs',
                     'scripts/release/node-linux-arm64.sha256', 'models/catalog.json',
                     'policies/anthropic-model-abuse.json', 'docs/assets/savior.svg',
                     'hooks/register.tsx', 'src/protocol.ts', '.claude-plugin/plugin.json'):
            with self.subTest(path=path):
                files = {**self.new, path: 'changed packaged input'}
                changed = native_loader.describe_migration({**self.sources(), 'new': snapshot(files)})
                self.assertNotEqual(original['input_sha256'], changed['input_sha256'])
                self.assertIn(path, changed['inputs']['new'])

    def test_a_tracked_historical_shim_cannot_be_classified_as_unknown(self):
        for path in ('native', 'native/index.cjs', 'Native/index.cjs', 'NATIVE',
                     'native/index.cjs/index.js', 'native/index.cjs.js'):
            with self.subTest(path=path):
                files = {**self.old, path: 'module.exports = {}'}
                self.assertIsNone(native_loader.describe_migration({**self.sources(), 'old': snapshot(files)}))
                sources = self.sources()
                sources['old'].excluded = frozenset({path})
                self.assertIsNone(native_loader.describe_migration(sources))

    def test_a_file_cannot_occupy_a_recipe_directory(self):
        for path in ('native', 'Native', 'native.', '.github', 'platforms'):
            with self.subTest(path=path):
                files = {**self.new, path: 'file occupying a required directory'}
                self.assertIsNone(native_loader.describe_migration({**self.sources(), 'new': snapshot(files)}))

    def test_ambiguous_checkout_names_block_the_migration_on_either_side(self):
        for side, files in (('old', self.old), ('new', self.new)):
            for path in ('PACKAGE.JSON', 'package.json.', 'CrAtEs/other.txt', 'pAckage.json/entry.js'):
                with self.subTest(side=side, path=path):
                    alias = snapshot({**files, path: 'case alias'})
                    self.assertIsNone(native_loader.describe_migration({**self.sources(), side: alias}))
                    source = self.sources()
                    source[side].excluded = frozenset({path})
                    self.assertIsNone(native_loader.describe_migration(source))

    def test_local_handoff_refuses_the_superseded_bridge(self):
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

    def test_local_entry_point_refuses_incomplete_source_and_stale_revisions(self):
        sources = self.sources()
        sources['new'].files.pop('crates/node/api-v1.d.ts')
        base, head = sources['old'].revision, sources['new'].revision
        with patch.object(local_native_packet, 'git_snapshots', return_value=sources):
            self.assertIn('blocked',local_native_packet.packet_for(base,head))
            with self.assertRaisesRegex(ValueError, 'revision changed'):
                local_native_packet.packet_for(head,base)
