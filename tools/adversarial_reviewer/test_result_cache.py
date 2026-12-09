import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from result_cache import get, key, put
from adversarial_review import run_model_reviewer

DIFF = 'diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-old\n+new\n'


class CacheTests(unittest.TestCase):
    def test_dependency_analyzer_changes_invalidate_cached_assessments(self):
        import result_cache
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in result_cache.SOURCES:
                (root/name).write_text((result_cache.ROOT/name).read_text())
            with patch.object(result_cache, 'ROOT', root):
                original = key('assessment', ['same diff and evidence'])
                for name in ['javascript_evidence.py', 'lockfile_evidence.py', 'rust_evidence.py', 'rust_macros.py']:
                    with self.subTest(module=name):
                        path = root/name
                        before = path.read_text()
                        path.write_text(before+'\nCACHE_CHANGE = True\n')
                        self.assertNotEqual(key('assessment', ['same diff and evidence']), original)
                        path.write_text(before)
                for name in ['budget.py', 'cost_policy.py', 'quote.py', 'reporting.py']:
                    with self.subTest(policy_module=name):
                        path = root/name
                        before = path.read_text()
                        path.write_text(before+'\nPOLICY_CHANGE = True\n')
                        self.assertEqual(key('assessment', ['same diff and evidence']), original)
                        path.write_text(before)
                models_path = root/'models.json'
                before_models = models_path.read_text()
                models_data = json.loads(before_models)
                models_data['models']['amazon_ergo']['pricing']['checked'] = '2026-12-08'
                models_path.write_text(json.dumps(models_data, indent=2))
                self.assertEqual(key('qualification', ['same routing']), key('qualification', ['same routing']))
                models_path.write_text(before_models)

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = directory.name
        env = patch.dict(os.environ, REVIEW_RESULT_CACHE=directory.name)
        env.start()
        self.addCleanup(env.stop)

    def test_validated_result_reused_but_changed_context_misses(self):
        with patch('egm.review', return_value=('APPROVE', [], 'No concrete defect found.')) as model:
            run_model_reviewer(DIFF, ['a.py'], 'pending checks')
            run_model_reviewer(DIFF, ['a.py'], 'pending checks')
            self.assertEqual(model.call_count, 1)
            run_model_reviewer(DIFF, ['a.py'], 'passed checks')
            run_model_reviewer(DIFF, ['a.py'], 'passed checks', supporting_context='new dependency')
            self.assertEqual(model.call_count, 3)

    def test_incomplete_results_are_not_cached(self):
        with patch('egm.review', return_value=('COMMENT', [], 'review incomplete: missing context')) as model:
            for _ in range(2):
                run_model_reviewer(DIFF, ['a.py'], '')
            self.assertEqual(model.call_count, 2)

    def test_expiry_corruption_and_version_change(self):
        identity = key('test', ['settings'])
        with patch('result_cache.time.time', return_value=100):
            put(identity, {'value': 1})
        with patch('result_cache.time.time', return_value=200):
            self.assertIsNone(get(identity, 99))
            self.assertEqual(get(identity, 101), {'value': 1})
        with patch('result_cache.fingerprint', return_value='changed'):
            self.assertNotEqual(key('test', ['settings']), identity)
        (Path(self.directory)/(identity+'.json')).write_text('broken')
        self.assertIsNone(get(identity, 86400))

    def test_qualified_cache_is_reused_without_calling_model(self):
        from qualify import qualify
        from budget import Ledger
        ledger = str(Path(self.directory)/'ledger.db')
        Ledger(ledger)
        value = {'qualified': True, 'cases': [{'passed': True}],
                 'comparison': {'baseline': {'passed': True}}, 'strategy': 'baseline'}
        with patch.dict(os.environ, REVIEW_BUDGET_LEDGER=ledger), patch('qualify._qualify', return_value=value) as model:
            qualify(str(Path(self.directory)/'qualification.json'))
            with patch('result_cache.time.time', return_value=10**10):
                result = qualify(str(Path(self.directory)/'qualification.json'))
            self.assertEqual(model.call_count, 1)
            self.assertTrue(result['cache_hit'])

    def test_zip_restore_ignores_path_traversal_and_expired_entries(self):
        import zipfile
        from result_cache import restore
        archive = Path(self.directory)/'cache.zip'
        identity = key('test', [])
        with zipfile.ZipFile(archive, 'w') as zipped:
            zipped.writestr('../escape.json', '{}')
            zipped.writestr(identity+'.json', json.dumps({'key': identity, 'created': 0, 'value': 'expired'}))
        restore([archive])
        self.assertIsNone(get(identity, 7*86400))
        self.assertFalse((Path(self.directory).parent/'escape.json').exists())
