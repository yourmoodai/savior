"""Review evidence for revision-local Python module loading and AST traversal."""
import unittest

from python_evidence import known_research_environment, qualified_initializers
from source_graph import GitSnapshot, Graph, MemorySnapshot


ENTRY = 'tools/trial/entry.py'
LEDGER = 'tools/common/ledger.py'
LOADER = """from pathlib import Path
import importlib.util
base = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("trial", base.parent / "common/ledger.py")
trial = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trial)
"""
BOUNDARIES = """import ast
def boundaries(source):
    tree = ast.parse(source)
    return sorted({min([node.lineno, *[d.lineno for d in getattr(node, "decorator_list", [])]]) - 1
                   for node in tree.body} - {0})
"""


def analyze(files, excluded=()):
    snapshot = MemorySnapshot(files)
    snapshot.excluded = frozenset(excluded)
    graph = Graph({'new': snapshot, 'old': MemorySnapshot({})})
    roots = graph.module('new', ENTRY)
    closure, issues = graph.closure(roots)
    return {graph.nodes[n].text for n in closure}, issues


class PythonFileEvidenceTests(unittest.TestCase):
    def test_archived_preamble_requires_every_imported_blob_and_import_location(self):
        entry = 'tools/review_routing_research/cost_calibration.py'
        files = {path: blobs[0] for path, blobs in qualified_initializers().items()}
        def established(changes):
            snapshot = GitSnapshot('fixture', {**files, **changes}, {})
            return known_research_environment(snapshot, entry)
        self.assertTrue(established({}))
        for path in ('tools/review_routing_research/live_packing.py',
                     'tools/adversarial_reviewer/research_ledger.py',
                     'tools/adversarial_reviewer/pathlib/__init__.py',
                     'tools/review_routing_research/importlib.pyd', 'sitecustomize.py'):
            with self.subTest(path=path):
                self.assertFalse(established({path: 'changed'}))
        self.assertFalse(known_research_environment(MemorySnapshot(files), entry))

    def test_file_import_contributes_executable_transitive_evidence(self):
        helper = 'def reserve():\n    return 42\n'
        ledger = 'from helper import reserve\ndef quote():\n    return reserve()\n'
        files = {ENTRY: LOADER, LEDGER: ledger, 'tools/common/helper.py': helper}
        evidence, issues = analyze(files)
        self.assertEqual(issues, [])
        self.assertIn(helper.strip(), evidence)
        self.assertIn('def quote():\n    return reserve()', evidence)
        files[LEDGER] += 'def unresolved(name):\n    return __import__(name)\n'
        self.assertTrue(analyze(files)[1])

    def test_unproven_file_loads_remain_unresolved(self):
        for old, new in (
                ('"common/ledger.py"', 'chosen_path'),
                ('"common/ledger.py"', '"../tools/common/ledger.py"'),
                ('"common/ledger.py"', '"/common/ledger.py"'),
                ('base.parent /', 'base /'),
                ('"trial", base.parent', '"trial", loader=choose(), location=base.parent'),
                ('import importlib.util', 'import other as importlib'),
                ('import importlib.util', 'import importlib.util\nimport configure'),
                ('base = Path', 'Path = custom\nbase = Path'),
                ('base = Path', 'from other import *\nbase = Path'),
                ('base = Path', 'f"{configure()}"\nbase = Path'),
                ('trial = importlib', 'spec.loader = custom\ntrial = importlib'),
                ('exec_module(trial)', 'exec_module(other)'),
                ('exec_module(trial)', 'exec_module(trial)\nalias = spec')):
            with self.subTest(new=new):
                files = {ENTRY: LOADER.replace(old, new), LEDGER: 'pass', 'tools/trial/configure.py': 'configured = True'}
                self.assertTrue(analyze(files)[1])
        self.assertTrue(analyze({ENTRY: LOADER}, excluded=[LEDGER])[1])
        self.assertTrue(analyze({ENTRY: LOADER})[1])
        self.assertTrue(analyze({ENTRY: LOADER, LEDGER: 'pass', 'tools/trial/pathlib.py': 'pass'})[1])

    def test_optional_decorator_lookup_requires_the_parsed_tree(self):
        self.assertTrue(analyze({ENTRY: BOUNDARIES})[1])
        for old, new in (('ast.parse(source)', 'custom(source)'), ('in tree.body', 'in other.body'),
                         ('"decorator_list"', 'field'), ('tree = ast', 'tree = other\n    alias = ast\n    tree = ast'),
                         ('def boundaries(source)', 'def boundaries(source, getattr)')):
            with self.subTest(new=new):
                self.assertTrue(analyze({ENTRY: BOUNDARIES.replace(old, new)})[1])
        self.assertTrue(analyze({ENTRY: BOUNDARIES, 'ast/__init__.py': 'pass'})[1])
