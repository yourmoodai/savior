import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import ci_impact


class ImpactTests(unittest.TestCase):
    def test_deploy_only_uses_every_changed_path(self):
        paths = [f'deploy/file_{i}.tf' for i in range(301)]
        self.assertEqual(ci_impact.change_scope(paths), 'deploy-only')
        self.assertEqual(ci_impact.change_scope(paths + ['crates/core/src/lib.rs']), 'full')

    def test_early_windows_receiver_tracks_network_build_inputs(self):
        for path in ('crates/network/tests/receiver.rs', 'crates/core/src/lib.rs', 'Cargo.lock',
                     'rust-toolchain.toml', 'Cargo.toml', 'models/catalog.json',
                     'fixtures/network/development-policy.json', '.cargo/config.toml'):
            with self.subTest(path=path):
                self.assertTrue(ci_impact.receiver_required(['README.md', path]))
        self.assertTrue(ci_impact.receiver_required(None))
        self.assertFalse(ci_impact.receiver_required(['inspector/app.js', 'README.md']))

    def test_pr_combines_build_neutral_changes_but_keeps_shipped_inputs(self):
        neutral = ['docs/adr/0014-bind-native-addons-to-reviewed-source.md', 'tests/pr-validation.spec.mjs',
                   'tools/adversarial_reviewer/native_loader.py', '.github/workflows/site.yml',
                   '.github/dependabot.yml', '.github/actions/ensure-apt-sources/action.yml']
        self.assertEqual(ci_impact.pr_scope(neutral, '', ''), 'build-neutral')
        for path in ('Cargo.lock', 'bridge/cli.mjs', 'crates/core/src/lib.rs', 'scripts/release/package.py',
                     '.github/workflows/native-stage.yml', '.github/workflows/detector.yml', 'docs/assets/savior.svg', 'unknown-input'):
            with self.subTest(path=path):
                self.assertEqual(ci_impact.pr_scope(neutral+[path], '', ''), 'full')

    def test_only_browser_setup_in_the_release_action_skips_native_on_a_pr(self):
        runner = b"    - if: inputs.runner_label == 'ubuntu-24.04'\n"
        install = runner + b'      run: ./node_modules/.bin/playwright install --with-deps --only-shell chromium\n'
        setup = runner + b'      uses: ./.github/actions/ensure-apt-sources\n'
        old = b'    - run: npm run build\n' + install
        updated = old.replace(install,setup+install)
        entry = b'100644 blob test\taction.yml'
        for after,scope in [(updated,'build-neutral'), (updated.replace(b'npm run build',b'npm run other'),'full'),
                            (setup+old,'full')]:
            with self.subTest(scope=scope), patch.object(subprocess,'check_output',
                    side_effect=['base',entry,old,entry,after]):
                self.assertEqual(ci_impact.pr_scope([ci_impact.BUILD_ACTION], 'base', 'head'), scope)
        self.assertEqual(ci_impact.change_scope([ci_impact.BUILD_ACTION]), 'full')

    def test_documentation_skips_native_without_hiding_unknown_inputs(self):
        docs = ['README.md', 'docs/adr/0016-local-emotional-privacy.md',
                'CONTRIBUTING.md', 'SECURITY.md', '.github/pull_request_template.md', '.github/ISSUE_TEMPLATE/bug.yml']
        self.assertEqual(ci_impact.change_scope(docs), 'documentation-only')
        for path in ['docs/assets/savior.svg', 'crates/core/src/lib.rs', '.github/CODEOWNERS',
                     '.github/workflows/pr-controller.yml', 'models/catalog.json']:
            self.assertEqual(ci_impact.change_scope(docs + [path]), 'full')

    def test_main_carries_changes_since_the_last_success_across_cancelled_pushes(self):
        earlier, cancelled, current = (letter * 40 for letter in 'abc')
        env = {'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF': 'refs/heads/main',
               'GITHUB_WORKFLOW': 'release qualification', 'BASE_SHA': cancelled, 'HEAD_SHA': current,
               'VALIDATION_TEST': ''}
        with patch.dict(os.environ, env), patch.object(subprocess, 'check_output', side_effect=[
                earlier + '\n', b'crates/core/src/lib.rs\0site/zola.toml\0']) as run:
            self.assertEqual(ci_impact.change_scope(ci_impact.build_paths()), 'full')
            self.assertIn('success', run.call_args_list[0].args[0])
            self.assertEqual(run.call_args_list[1].args[0][-3:], [earlier, current, '--'])
        with patch.dict(os.environ, env), patch.object(subprocess, 'check_output', return_value=''):
            self.assertIsNone(ci_impact.build_paths())

    def test_security_is_required_even_for_website_only_verification(self):
        needs = {
            'context': {'result': 'success', 'outputs': {'native_required': 'false','deploy_changed':'false'}},
            'deploy': {'result':'skipped'},
            'tooling': {'result': 'success'}, 'security': {'result': 'success'},
            'coreml': {'result': 'skipped'}, 'release-tools': {'result': 'skipped'},
        }
        with patch.object(sys, 'argv', ['ci_impact.py', 'verification']):
            with patch.dict(os.environ, {'RESULTS': json.dumps(needs)}):
                ci_impact.main()
            for status in ['failure', 'cancelled', 'skipped']:
                needs['security']['result'] = status
                with self.subTest(status=status), \
                        patch.dict(os.environ, {'RESULTS': json.dumps(needs)}):
                    with self.assertRaises(ValueError):
                        ci_impact.main()
            needs['context']['outputs'].update(deploy_changed='true',deploy_only='true')
            needs['tooling']['result']='skipped'
            needs['security']['result']='skipped'
            for result in ('success','failure','skipped'):
                needs['deploy']['result']=result
                with patch.dict(os.environ, {'RESULTS': json.dumps(needs)}):
                    if result=='success':
                        ci_impact.main()
                    else:
                        with self.assertRaises(ValueError):
                            ci_impact.main()

    def test_browser_selection_is_independent_of_native_scope(self):
        for path in ('site/content/_index.md', 'scripts/test-site.mjs', 'scripts/site.py',
                     'package-lock.json', 'docs/assets/savior.svg', '.github/workflows/site.yml'):
            with self.subTest(path=path):
                self.assertTrue(ci_impact.site_required([path, 'crates/core/src/lib.rs']))
        self.assertFalse(ci_impact.site_required(['README.md', 'Cargo.lock', 'scripts/release/test_ci_impact.py']))
        self.assertTrue(ci_impact.site_required(None))

    def test_site_review_requires_a_known_merge_diff(self):
        with patch.object(sys, 'argv', ['ci_impact.py', 'site-review']), patch.dict(
                os.environ, BASE_SHA='a' * 40, TEST_SHA='b' * 40):
            for paths in (None, [], ['site/page.md'], ['README.md']):
                with patch.object(ci_impact, 'changed_paths', return_value=paths), patch('builtins.print') as output:
                    if not paths:
                        with self.assertRaises(ValueError):
                            ci_impact.main()
                    else:
                        ci_impact.main()
                        output.assert_called_once_with('site_check=' + ('browser' if paths[0].startswith('site/') else 'none'))

    def test_website_and_shared_inputs(self):
        self.assertEqual(ci_impact.change_scope([
            'site/templates/base.html', 'scripts/site.py', 'scripts/test-site.mjs',
            'docs/assets/social-preview.png', 'docs/assets/social-preview.svg', '.github/workflows/site.yml']), 'website-only')
        for path in ['crates/core/src/lib.rs', 'Cargo.lock', 'package-lock.json',
                     'scripts/release/package.py', '.github/workflows/verify.yml',
                     'scripts/release/ci_impact.py', 'unknown-input']:
            with self.subTest(path=path):
                self.assertEqual(ci_impact.change_scope(['site/zola.toml', path]), 'full')

    def test_reviewer_scope_requires_an_exclusively_review_diff(self):
        review = ['tools/local_review/assess.mjs', 'tests/local-review.spec.mjs']
        self.assertEqual(ci_impact.change_scope(review), 'reviewer-only')
        for paths in (None, [], ['Cargo.toml', 'crates/network/src/adapter.rs'],
                      review + ['package-lock.json'], review + ['tests/review-transport.spec.mjs'],
                      review + ['site/zola.toml'], ['tools/local_review_other/run.mjs']):
            with self.subTest(paths=paths):
                self.assertEqual(ci_impact.change_scope(paths), 'full')

    def test_missing_history_and_manual_dispatch_require_builds(self):
        self.assertIsNone(ci_impact.changed_paths('', 'a' * 40, 'push'))
        self.assertIsNone(ci_impact.changed_paths('0' * 40, 'a' * 40, 'push'))
        self.assertIsNone(ci_impact.changed_paths('a' * 40, 'b' * 40, 'workflow_dispatch'))
        with patch.object(subprocess, 'check_output', side_effect=subprocess.CalledProcessError(1, 'git')):
            self.assertIsNone(ci_impact.changed_paths('a' * 40, 'b' * 40, 'push'))

    def test_rename_retains_removed_source_path(self):
        with tempfile.TemporaryDirectory() as directory:
            def git(*args):
                return subprocess.check_output(['git', '-C', directory, *args]).decode().strip()
            git('init', '-q')
            source = Path(directory) / 'runtime.rs'
            source.write_text('runtime input')
            git('add', '.')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'initial')
            base = git('rev-parse', 'HEAD')
            (Path(directory) / 'site').mkdir()
            git('mv', 'runtime.rs', 'site/runtime.rs')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'move')
            head = git('rev-parse', 'HEAD')
            original = subprocess.check_output
            with patch.object(subprocess, 'check_output', side_effect=lambda cmd: original(cmd, cwd=directory)):
                for event in ['push', 'pull_request']:
                    paths = ci_impact.changed_paths(base, head, event)
                    self.assertIn('runtime.rs', paths)
                    self.assertEqual(ci_impact.change_scope(paths), 'full')

    def test_gates_accept_only_intentional_skips(self):
        for required in ['true', 'false']:
            expected = 'success' if required == 'true' else 'skipped'
            needs = {'context': {'result': 'success', 'outputs': {'native_required': required}},
                     'tooling': {'result': 'success'}, 'coreml': {'result': expected}}
            ci_impact.check_gate(needs, 'context', ['tooling'], ['coreml'])
            needs['tooling']['result'] = 'failure'
            with self.assertRaises(ValueError):
                ci_impact.check_gate(needs, 'context', ['tooling'], ['coreml'])
            needs['tooling']['result'] = 'success'
            for bad in ['failure', 'cancelled', 'skipped' if required == 'true' else 'success']:
                needs['coreml']['result'] = bad
                with self.assertRaises(ValueError):
                    ci_impact.check_gate(needs, 'context', ['tooling'], ['coreml'])
        for context in [{'result': 'failure'}, {'result': 'success', 'outputs': {}}]:
            with self.assertRaises(ValueError):
                ci_impact.check_gate({'context': context}, 'context', [], [])


if __name__ == '__main__':
    unittest.main()
