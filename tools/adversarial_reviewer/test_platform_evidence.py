"""Closure tests for platform-specific and frozen file dependencies."""
import base64
import json
import unittest

from source_graph import Graph
from test_source_graph import sources


CRATE_MANIFEST = {'crate/Cargo.toml': '[package]\nname="demo"\nversion="0.1.0"\n'}


class PlatformEvidenceTests(unittest.TestCase):
    def graph(self, files, path, name):
        graph = Graph(sources({}, files))
        root = next(n for n in graph.module('new', path) if name in graph.nodes[n].names)
        nodes, issues = graph.closure([root])
        return [graph.nodes[n] for n in nodes], issues

    def test_cc_builder_includes_the_frozen_compiler_input(self):
        path = 'crate/build.rs'
        native = 'crate/src/bridge.m'
        compile_call = 'fn main() { cc::Build::new().file(%s).compile("bridge"); }'
        source = '#import <CoreML/CoreML.h>\nint bridge_version(void) { return 1; }\n'
        nodes, issues = self.graph({**CRATE_MANIFEST, path:compile_call % '"src/bridge.m"', native:source}, path, 'main')
        self.assertFalse(issues)
        self.assertEqual([node.text for node in nodes if node.path == native], [source])
        for value in ('"missing.m"', '"../outside.m"', 'env!("BRIDGE_FILE")'):
            with self.subTest(value=value):
                _, issues = self.graph({**CRATE_MANIFEST, path:compile_call % value, 'outside.m':source}, path, 'main')
                self.assertTrue(any('unresolved dynamic dependency' in issue for issue in issues))

    def test_cc_builder_retains_transitive_headers_from_each_including_directory(self):
        path = 'crate/build.rs'
        files = {**CRATE_MANIFEST, path: 'fn main() { cc::Build::new().file("src/bridge.c").compile("demo"); }',
                 'crate/src/bridge.c': '#include "detail/bridge.h"\nint version(void) { return VERSION; }',
                 'crate/src/detail/bridge.h': '#pragma once\n#include "version.h"\n',
                 'crate/src/detail/version.h': '#define VERSION 17\n',
                 'crate/src/version.h': '#define VERSION 99\n'}
        nodes, issues = self.graph(files, path, 'main')
        self.assertFalse(issues)
        expected = {name: text for name, text in files.items() if name not in (path, 'crate/src/version.h')}
        self.assertEqual({node.path: node.text for node in nodes if node.path != path}, expected)
        del files['crate/src/detail/version.h']
        self.assertTrue(self.graph(files, path, 'main')[1])

    def test_cc_builder_blocks_unresolved_preprocessor_inputs(self):
        path = 'crate/build.rs'
        files = {**CRATE_MANIFEST, path: 'fn main() { cc::Build::new().file("src/bridge.c").compile("demo"); }'}
        for source in ('#include HEADER\n', '#include <vendor.h>\n', '#include_next "bridge.h"\n',
                       '#embed "data.bin"\n', '#if __has_include("optional.h")\n#endif\n',
                       '@import OtherKit;\n', '#pragma clang module import OtherKit\n'):
            with self.subTest(source=source):
                _, issues = self.graph({**files, 'crate/src/bridge.c': source}, path, 'main')
                self.assertTrue(issues)

    def test_cc_builder_preserves_every_chained_compiler_input(self):
        path = 'crate/build.rs'
        files = {**CRATE_MANIFEST, 'crate/a.c':'int a;', 'crate/b.c':'int b;', 'crate/c.c':'int c;'}
        for expression in ('cc::Build::new().file("a.c").file("b.c").file("c.c")',
                           'cc :: Build :: default().files(["a.c","b.c"]).flag("-fobjc-arc").file("c.c")',
                           '::cc::Build::new().files(&["a.c","b.c","c.c"])'):
            with self.subTest(expression=expression):
                nodes, issues = self.graph({**files, path:'fn main() {'+expression+'.compile("demo");}'}, path, 'main')
                self.assertFalse(issues)
                self.assertEqual({n.path:n.text for n in nodes if n.path != path}, files)

    def test_cc_inputs_use_the_package_root_for_custom_build_scripts(self):
        for script in ('scripts/build.rs', 'scripts/compile.rs'):
            with self.subTest(script=script):
                path = 'crate/' + script
                manifest = 'crate/Cargo.toml'
                native = 'crate/src/bridge.c'
                decoy = 'crate/scripts/src/bridge.c'
                files = {manifest: f'[package]\nname="demo"\nversion="0.1.0"\nbuild="{script}"\n',
                         path: 'fn main() { cc::Build::new().file("src/bridge.c").compile("bridge"); }',
                         native: 'int compiled;', decoy: 'int unused;'}
                nodes, issues = self.graph(files, path, 'main')
                self.assertFalse(issues)
                paths = {node.path for node in nodes}
                self.assertIn(native, paths)
                self.assertIn(manifest, paths)
                self.assertNotIn(decoy, paths)
                del files[native]
                _, issues = self.graph(files, path, 'main')
                self.assertTrue(any('unresolved dynamic dependency' in issue for issue in issues))

    def test_cc_builder_requires_one_owning_package(self):
        path = 'crate/build.rs'
        files = {path: 'fn main() { cc::Build::default().file("x.c").compile("x"); }', 'crate/x.c': 'int x;'}
        for manifests in ({}, {'crate/Cargo.toml': CRATE_MANIFEST['crate/Cargo.toml'] + 'build=false\n'},
                          {**CRATE_MANIFEST, 'peer/Cargo.toml': '[package]\nname="peer"\nbuild="../crate/build.rs"\n'}):
            with self.subTest(manifests=manifests):
                _, issues = self.graph({**files, **manifests}, path, 'main')
                self.assertTrue(any('unresolved dynamic dependency' in issue for issue in issues))

    def test_cc_builder_rejects_partial_or_unresolved_input_lists(self):
        path = 'crate/build.rs'
        for expression in ('cc::Build::new().file("a.c").file("missing.c").compile("a")',
                           'cc::Build::new().file("a.c").file(source).compile("a")',
                           'cc::Build::new().files(sources).compile("a")',
                           'cc::Build::new().file("a.c").object("other.o").compile("a")',
                           'cc::Build::new().file("a.c").flag("-include").compile("a")',
                           'let mut build = cc::Build::new(); build.file("a.c"); build.compile("a")'):
            with self.subTest(expression=expression):
                _, issues = self.graph({**CRATE_MANIFEST, path:'fn main() {'+expression+';}', 'crate/a.c':'int a;'}, path, 'main')
                self.assertTrue(any('unresolved dynamic dependency' in issue for issue in issues))

    def test_deferred_registry_import_retains_the_manifest_and_exact_lock_record(self):
        name = '@example/sdk'
        path = 'bridge/review.mjs'
        manifest = {'name': 'client', 'dependencies': {name: '1.2.3'}}
        entry = {'version': '1.2.3', 'resolved': 'https://registry.npmjs.org/@example/sdk/-/sdk-1.2.3.tgz',
                 'integrity': 'sha512-'+base64.b64encode(bytes(range(64))).decode()}
        key = 'node_modules/'+name
        lock = {'lockfileVersion': 3, 'packages': {'': manifest, key: entry, 'node_modules/other': {}}}
        files = {path: 'export async function load() { return import("@example/sdk"); }',
                 'package.json': json.dumps(manifest), 'package-lock.json': json.dumps(lock, indent=2)}
        graph = Graph(sources({}, files))
        root = next(n for n in graph.module('new', path) if 'load' in graph.nodes[n].names)
        nodes, issues = graph.closure([root])
        self.assertFalse(issues)
        self.assertIn(name+'@1.2.3', graph.external_imports)
        support = '\n'.join(graph.nodes[n].text for n in nodes)
        for value in (files['package.json'], entry['integrity'], entry['resolved'], '"lockfileVersion": 3'):
            self.assertIn(value, support)
        self.assertNotIn('node_modules/other', support)
        for field, value in [('version', '^1.2.3'), ('integrity', 'sha512-AQ=='), ('link', True),
                             ('resolved', 'file:local-sdk'), ('name', '@example/other')]:
            changed = {**lock, 'packages': {**lock['packages'], key: {**entry, field: value}}}
            with self.subTest(field=field):
                self.assertTrue(self.graph({**files, 'package-lock.json': json.dumps(changed)}, path, 'load')[1])
        controls = [{'bridge/package.json': '{}'}, {'bridge/node_modules/@example/sdk/index.js': ''},
                    {'package.json': json.dumps({**manifest, 'name': name})},
                    {'package.json': json.dumps({**manifest, 'dependencies': {name: '^1.2.3'}})},
                    {'npm-shrinkwrap.json': '{}'}, {'package-lock.json': '{}'},
                    {path: files[path].replace('"@example/sdk"', 'process.env.SDK')}]
        for changed in controls:
            with self.subTest(changed=list(changed)):
                self.assertTrue(self.graph({**files, **changed}, path, 'load')[1])
        snapshot = sources({}, files)
        snapshot['new'].excluded = {'bridge/node_modules'}
        graph = Graph(snapshot)
        self.assertTrue(graph.closure(graph.module('new', path))[1])

    def test_platform_alias_keeps_both_nested_modules(self):
        files = {
            'src/lib.rs': 'mod transport;\nmod windows;\n',
            'src/windows.rs': 'pub fn unrelated() {}',
            'src/transport.rs': '#[cfg(unix)]\nmod unix;\n#[cfg(windows)]\nmod windows;\n'
                                '#[cfg(unix)]\nuse unix as platform;\n#[cfg(windows)]\nuse windows as platform;\n'
                                'pub fn serve() { platform::listen(); }',
            'src/transport/unix.rs': 'pub fn listen() { local(); }\nfn local() {}',
            'src/transport/windows.rs': 'pub fn listen() { pipe(); }\nfn pipe() {}',
        }
        nodes, issues = self.graph(files, 'src/transport.rs', 'serve')
        self.assertFalse(issues)
        text = '\n'.join(n.text for n in nodes)
        for item in ('fn local()', 'fn pipe()', '#[cfg(unix)]', '#[cfg(windows)]'):
            self.assertIn(item, text)
        self.assertNotIn('fn unrelated()', text)
        overlapping = dict(files)
        overlapping['src/transport.rs'] = files['src/transport.rs'].replace('#[cfg(windows)]', '#[cfg(unix)]')
        self.assertTrue(self.graph(overlapping, 'src/transport.rs', 'serve')[1])
        files['src/transport/windows.rs'] = 'pub fn absent() {}'
        self.assertTrue(self.graph(files, 'src/transport.rs', 'serve')[1])

    def test_grouped_self_retains_local_binding_and_accepts_registry_import(self):
        files = {'src/lib.rs': 'mod codec;\nmod consumer;',
                 'src/consumer.rs': 'use crate::codec::{self, Item};\nuse serde::de::{self, Error};\n'
                                    'fn check() -> Item { codec::read() }',
                 'src/codec.rs': 'pub struct Item;\npub fn read() -> Item { Item }'}
        graph = Graph(sources({}, files))
        nodes, issues = graph.closure(graph.module('new', 'src/consumer.rs'))
        self.assertFalse(issues)
        self.assertIn('serde::de', graph.external_imports)
        self.assertTrue(any('fn read()' in graph.nodes[n].text for n in nodes))

    def test_literal_javascript_import_retains_namespace_and_transitive_code(self):
        files = {'a.mjs': 'export async function load() { return import("./module.mjs"); }',
                 'module.mjs': 'import { helper } from "./helper.mjs";\n'
                               'export function first() { return helper(); }\nexport function second() {}',
                 'helper.mjs': 'export function helper() { return 71; }'}
        nodes, issues = self.graph(files, 'a.mjs', 'load')
        self.assertFalse(issues)
        text = '\n'.join(n.text for n in nodes)
        for fragment in ('function first()', 'function second()', 'return 71'):
            self.assertIn(fragment, text)
        for expression in ('import(path)', 'import("./absent.mjs")', 'import("./" + name)', 'import("/tmp/native.js")'):
            files['a.mjs'] = 'export function load(path, name) { return ' + expression + '; }'
            with self.subTest(expression=expression):
                self.assertTrue(self.graph(files, 'a.mjs', 'load')[1])

    def test_import_time_dynamic_namespace_retains_the_whole_module(self):
        files = {'main.mjs': 'import { use } from "./a.mjs";\nexport function run() { return use(); }',
                 'a.mjs': 'const startup = import("./loaded.js");\nexport function use() { return 1; }',
                 'loaded.js': 'export function opaque() { return eval("dynamic"); }'}
        self.assertTrue(self.graph(files, 'main.mjs', 'run')[1])

    def test_unresolved_calls_identify_the_side_and_column_without_hiding_other_dependencies(self):
        source = ('export function run(name) {\n'
                  '  require(name); import(name);\n'
                  '  eval(name);\n'
                  '}')
        graph = Graph(sources({'a.mjs':source}, {'a.mjs':'\n'+source}))
        for side, row in (('old', 2), ('new', 3)):
            root = next(n for n in graph.module(side, 'a.mjs') if 'run' in graph.nodes[n].names)
            _, issues = graph.closure([root])
            self.assertIn(f'unresolved dynamic dependency: {side} a.mjs:{row}:3', issues)
            self.assertIn(f'unresolved dynamic dependency: {side} a.mjs:{row}:18', issues)
            self.assertIn(f'unresolved dynamic dependency: a.mjs:{row-1}', issues)

    def test_importing_a_function_checks_its_default_but_defers_the_body(self):
        files = {'a.mjs': 'export function run(value = require(path)) {\n  import(other);\n}\nexport const x = 1;',
                 'main.mjs': 'import {x} from "./a.mjs";\nexport function read() { return x; }'}
        _, issues = self.graph(files, 'main.mjs', 'read')
        self.assertIn('unresolved dynamic dependency: new a.mjs:1:29', issues)
        self.assertFalse(any('a.mjs:2:' in issue for issue in issues))

    def test_missing_static_require_retains_each_call_site(self):
        source = 'export function run() {\n  require("./absent.cjs"); require("./absent.cjs");\n}'
        _, issues = self.graph({'dir/a.mjs': source}, 'dir/a.mjs', 'run')
        self.assertEqual(set(issues), {'unresolved local import: dir/absent.cjs',
                                      'unresolved require: new dir/a.mjs:2:28 -> dir/absent.cjs',
                                      'unresolved require: new dir/a.mjs:2:3 -> dir/absent.cjs'})

    def test_included_bytes_preserve_delimiters_and_block_missing_input(self):
        files = {'src/lib.rs': 'const RULES: &[u8] = include_bytes!("../rules.json");',
                 'rules.json': '[\n  "first",\n  "second"\n]\n'}
        nodes, issues = self.graph(files, 'src/lib.rs', 'RULES')
        self.assertFalse(issues)
        self.assertIn(files['rules.json'], [n.text for n in nodes])
        del files['rules.json']
        self.assertTrue(self.graph(files, 'src/lib.rs', 'RULES')[1])

    def test_hex_escape_in_a_format_string_retains_implicit_capture(self):
        files = {'src/lib.rs': 'const LABEL: &str = "test";\n'
                               r'fn render() -> String { format!("\x1b[31m{LABEL}\x1b[0m") }'}
        nodes, issues = self.graph(files, 'src/lib.rs', 'render')
        self.assertFalse(issues)
        self.assertTrue(any('LABEL' in n.names for n in nodes))

    def test_cargo_binary_binds_frozen_target_without_evaluating_env(self):
        manifest = '[package]\nname="example"\nversion="1.0.0"\n[[bin]]\nname="helper"\npath="src/main.rs"'
        files = {'Cargo.toml': manifest, 'src/main.rs': 'mod worker; fn main() { worker::run(); }',
                 'src/worker.rs': 'pub fn run() { println!("real target"); }',
                 'tests/run.rs': 'fn binary() { let _ = env!("CARGO_BIN_EXE_helper"); }'}
        nodes, issues = self.graph(files, 'tests/run.rs', 'binary')
        self.assertFalse(issues)
        self.assertEqual({n.path for n in nodes}, set(files))
        for path, value in [('Cargo.toml', manifest.replace('helper', 'other')), ('src/main.rs', 'fn main() { opaque!(); }')]:
            with self.subTest(path=path):
                self.assertTrue(self.graph({**files, path: value}, 'tests/run.rs', 'binary')[1])

    def test_parent_glob_preserves_registry_macro_provenance(self):
        files = {'Cargo.toml': '[package]\nname="app"\nversion="1.0.0"\n[dependencies]\nserde_json="1"',
                 'Cargo.lock': '[[package]]\nname="serde_json"\nversion="1.0.154"\n'
                               'source="registry+https://github.com/rust-lang/crates.io-index"',
                 'src/lib.rs': 'mod tests;\nuse serde_json::json;\npub struct Item;',
                 'src/tests.rs': 'use super::{Item, *};\nfn value() { let _ = json!({"key": 3}); }'}
        nodes, issues = self.graph(files, 'src/tests.rs', 'value')
        self.assertFalse(issues)
        self.assertIn('serde_json::json', {m['origin'] for n in nodes for m in n.macro_expansions})
        for path, addition in [('src/tests.rs', '\nuse other::*;'), ('Cargo.toml', '\n[patch.crates-io]\nserde_json={path="override"}')]:
            self.assertTrue(self.graph({**files, path: files[path] + addition}, 'src/tests.rs', 'value')[1])

    def test_select_tracks_branch_dependencies_and_rejects_opaque_expansions(self):
        files = {'Cargo.toml': '[package]\nname="app"\nversion="1.0.0"\n[dependencies]\ntokio="1.54.1"',
                 'Cargo.lock': '[[package]]\nname="tokio"\nversion="1.54.1"\n'
                               'source="registry+https://github.com/rust-lang/crates.io-index"',
                 'src/lib.rs': 'mod worker;\nasync fn run(s: Service) { tokio::select! {\n'
                               'value = worker::read() => s.save(value),\n_ = s.cancel() => (),\n} }',
                 'src/worker.rs': 'pub async fn read() -> u8 { 32 }'}
        nodes, issues = self.graph(files, 'src/lib.rs', 'run')
        self.assertFalse(issues)
        self.assertIn('src/worker.rs', [n.path for n in nodes])
        calls = {(c['expression'], c['line']) for n in nodes for c in n.limitations}
        self.assertIn(('s.save', 3), calls)
        self.assertIn(('s.cancel', 4), calls)
        for expr in ['worker::missing()', '{ hidden!() }', 's.cancel(), if enabled']:
            changed = files['src/lib.rs'].replace('worker::read()', expr)
            self.assertTrue(self.graph({**files, 'src/lib.rs': changed}, 'src/lib.rs', 'run')[1])

    def test_win32_globs_require_a_verified_namespace_and_locked_archive(self):
        files = {'Cargo.toml': '[package]\nname="app"\nversion="1.0.0"\n[dependencies]\nwindows-sys="0.61.2"',
                 'Cargo.lock': '[[package]]\nname="windows-sys"\nversion="0.61.2"\n'
                               'source="registry+https://github.com/rust-lang/crates.io-index"\n'
                               'checksum="ae137229bcbd6cdf0f7b80a31df61766145077ddf49416a728b02cb3921ff3fc"',
                 'src/lib.rs': 'use windows_sys::Win32::{Foundation::*, System::Pipes::*};\n'
                               'fn value() { let _ = format!("test"); }'}
        self.assertFalse(self.graph(files, 'src/lib.rs', 'value')[1])
        controls = [('Cargo.lock', files['Cargo.lock'].replace('ae137', 'ba137')),
                    ('Cargo.toml', files['Cargo.toml'] + '\n[patch.crates-io]\nwindows-sys={path="custom"}'),
                    ('src/lib.rs', files['src/lib.rs'].replace('Pipes', 'Unverified')),
                    ('src/lib.rs', 'mod windows_sys {}\n' + files['src/lib.rs']),
                    ('src/lib.rs', 'use local::windows_sys;\n' + files['src/lib.rs'])]
        for path, value in controls:
            with self.subTest(value=value):
                self.assertTrue(self.graph({**files, path: value}, 'src/lib.rs', 'value')[1])

    def test_binary_call_retains_package_library(self):
        manifest = ('[package]\nname="test-helper"\nversion="1.0.0"\n'
                    '[[bin]]\nname="helper"\npath="src/main.rs"')
        for crate, lib_path, lib_table in [('test_helper', 'src/lib.rs', ''),
                                           ('custom', 'lib/start.rs', '\n[lib]\nname="custom"\npath="lib/start.rs"')]:
            files = {'Cargo.toml': manifest + lib_table,
                     'tests/run.rs': 'fn binary() { let _ = env!("CARGO_BIN_EXE_helper"); }',
                     'src/main.rs': 'fn main() { ' + crate + '::run(); }',
                     lib_path: 'mod nested;\npub fn run() { nested::hidden(); }',
                     lib_path.rsplit('/', 1)[0] + '/nested.rs': 'pub fn hidden() {}'}
            with self.subTest(crate=crate):
                nodes, issues = self.graph(files, 'tests/run.rs', 'binary')
                self.assertFalse(issues)
                self.assertTrue(any(n.path.endswith('/nested.rs') and 'hidden' in n.names for n in nodes))
                files[lib_path] = 'pub fn run() { opaque!(); }'
                self.assertTrue(self.graph(files, 'tests/run.rs', 'binary')[1])

    def test_explicit_library_with_missing_source_stays_blocked(self):
        files = {'Cargo.toml': '[package]\nname="probe"\nversion="1"\n[lib]\npath="missing.rs"\n',
                 'src/main.rs': 'fn main() { probe::run(); }'}
        self.assertTrue(self.graph(files, 'src/main.rs', 'main')[1])
