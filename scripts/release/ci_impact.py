"""Classify the complete diff before selecting release qualification jobs."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


SITE_FILES = {'scripts/site.py', 'scripts/test-site.mjs',
              'docs/assets/social-preview.png', 'docs/assets/social-preview.svg', '.github/workflows/site.yml'}


REVIEW_DIRS = ('tools/local_review/', 'tools/adversarial_reviewer/', 'tools/review_routing_research/')
REVIEW_TESTS = {'tests/local-review.spec.mjs', 'tests/review-approval.spec.mjs',
                'tests/review-author-gate.spec.mjs', 'tests/review-pilot.spec.mjs',
                'tests/review-status.spec.mjs'}
DOC_FILES = {'README.md', 'CONTRIBUTING.md', 'SECURITY.md', '.github/pull_request_template.md'}
BUILD_ACTION = '.github/actions/release-build/action.yml'
BUILD_WORKFLOWS = {'.github/workflows/' + name + '.yml' for name in
                   ('detector', 'native-stage', 'release', 'qualification', 'prepare-release', 'development-release')}
CI_FILES = {'.github/dependabot.yml', '.github/CODEOWNERS', 'AGENTS.md',
            '.github/actions/ensure-apt-sources/action.yml', 'scripts/release/ci_impact.py',
            'scripts/release/test_ci_impact.py', 'scripts/release/workflow-policy.cjs',
            'scripts/release/lint_workflows.py',
            *('tests/' + name + '.spec.mjs' for name in ('pr-validation', 'pr-controller', 'authorize-validation',
                                                         'workflow-policy', 'ci-cancellation', 'dependabot-merge'))}


def change_scope(paths):
    if paths and all(path == 'deploy' or path.startswith('deploy/') for path in paths):
        return 'deploy-only'
    if paths and all(path in DOC_FILES or path.startswith('docs/') and path.endswith('.md')
                     or path.startswith('.github/ISSUE_TEMPLATE/') for path in paths):
        return 'documentation-only'
    if paths and all(path.startswith('site/') or path in SITE_FILES for path in paths):
        return 'website-only'
    if paths and all(path.startswith(REVIEW_DIRS) or path in REVIEW_TESTS for path in paths):
        return 'reviewer-only'
    return 'full'


def receiver_required(paths):
    inputs = {'Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'models/catalog.json',
              '.github/workflows/qualification.yml', 'scripts/release/ci_impact.py'}
    return paths is None or any(path in inputs or path.startswith(
        ('crates/network/', 'crates/core/', 'fixtures/network/', '.cargo/')) for path in paths)


def browser_setup_change(base, head):
    """Compare the native recipe with only the optional Playwright runner setup removed."""
    runner = b"    - if: inputs.runner_label == 'ubuntu-24.04'\n"
    setup = runner + b'      uses: ./.github/actions/ensure-apt-sources\n'
    shared_setup = runner + b'      uses: yourmoodai/.github/actions/ensure-apt-sources@a450624ba690c3f51252626661c8438a396bc4e8\n'
    browser = runner + b'      run: ./node_modules/.bin/playwright install --with-deps --only-shell chromium\n'
    try:
        parent = subprocess.check_output(['git', 'merge-base', base, head], text=True).strip()
        recipes = []
        for revision in (parent, head):
            entry = subprocess.check_output(['git', 'ls-tree', revision, '--', BUILD_ACTION]).split()
            if entry[:2] != [b'100644', b'blob']:
                return False
            text = subprocess.check_output(['git', 'cat-file', 'blob', entry[2]])
            if text.count(browser) != 1:
                return False
            recipes.append(text.replace(setup + browser, browser, 1).replace(shared_setup + browser, browser, 1))
        return recipes[0] == recipes[1]
    except (OSError, subprocess.CalledProcessError):
        return False


def pr_scope(paths, base, head):
    scope = change_scope(paths)
    if not paths or scope != 'full':
        return scope
    for path in paths:
        if (change_scope([path]) != 'full' or path in CI_FILES or path.startswith(('tools/ci/', '.vscode/'))
                or (path.startswith('.github/workflows/') and path not in BUILD_WORKFLOWS)):
            continue
        if path == BUILD_ACTION and browser_setup_change(base, head):
            continue
        return 'full'
    return 'build-neutral'


def changed_paths(base, head, event):
    if event == 'workflow_dispatch' and not os.environ.get('VALIDATION_TEST'):
        return None
    if any(not re.fullmatch(r'[0-9a-f]{40}', sha) or sha == '0' * 40
           for sha in (base, head)):
        return None
    revisions = [f'{base}...{head}'] if event in ('pull_request', 'pull_request_target') or bool(os.environ.get('VALIDATION_TEST')) else [base, head]
    try:
        output = subprocess.check_output(
            ['git', 'diff', '--name-only', '--no-renames', '-z', *revisions, '--'])
    except subprocess.CalledProcessError:
        return None
    return [os.fsdecode(path) for path in output.split(b'\0') if path]


def build_paths():
    event = os.environ['GITHUB_EVENT_NAME']
    base = os.environ.get('BASE_SHA', '')
    if os.environ.get('GITHUB_REF') == 'refs/heads/main' and (event == 'push' or (
            event == 'workflow_dispatch' and os.environ.get('MAIN_BUILD') == 'true' and not os.environ.get('VALIDATION_TEST'))):
        event = 'push'
        # The preceding push may have been cancelled before it built these inputs.
        try:
            workflow = os.environ['GITHUB_WORKFLOW']
            # Every successful Pages run on main carries the published site forward.
            # A manual qualification on main can instead be testing an open PR.
            events = [] if workflow == 'publish site' else ['--event', 'push']
            base = subprocess.check_output(['gh', 'run', 'list', '--workflow', workflow,
                '--branch', 'main', *events, '--status', 'success', '--limit', '1',
                '--json', 'headSha', '--jq', '.[0].headSha // empty'], text=True, timeout=30).strip()
        except (OSError, subprocess.SubprocessError):
            return None
    return changed_paths(base, os.environ.get('HEAD_SHA') or os.environ.get('GITHUB_SHA', ''), event)


def check_gate(needs, context_job, always_required, conditional):
    expected = {context_job, *always_required, *conditional}
    if set(needs) != expected or needs[context_job]['result'] != 'success':
        raise ValueError('ci context failed or dependency set changed')
    required = needs[context_job].get('outputs', {}).get('native_required')
    if required not in ('true', 'false'):
        raise ValueError('missing ci impact decision')
    for name in always_required:
        deploy_only = needs[context_job].get('outputs', {}).get('deploy_only') == 'true'
        if needs[name]['result'] != ('skipped' if deploy_only else 'success'):
            raise ValueError(f'required check did not succeed: {name}')
    for name in conditional:
        expected_result = 'success' if required == 'true' else 'skipped'
        if needs[name]['result'] != expected_result:
            raise ValueError(f'unexpected check result: {name}')


def site_required(paths):
    files = SITE_FILES | {'docs/assets/savior.svg', '.github/workflows/site-publish.yml',
                          'package.json', 'package-lock.json'}
    return paths is None or any(path.startswith('site/') or path in files for path in paths)


def main():
    if sys.argv[1:] == ['site-review']:
        paths = changed_paths(os.environ['BASE_SHA'], os.environ['TEST_SHA'], 'push')
        if not paths:
            raise ValueError('missing site review diff')
        print('site_check=' + ('browser' if site_required(paths) else 'none'))
        return
    if sys.argv[1:] == ['site-publish']:
        publish = site_required(build_paths())
        with Path(os.environ['GITHUB_OUTPUT']).open('a') as output:
            output.write(f'publish={str(publish).lower()}\n')
        return
    if len(sys.argv) == 2:
        needs = json.loads(os.environ['RESULTS'])
        if sys.argv[1] == 'verification':
            deploy = needs.pop('deploy')['result']
            changed = needs['context'].get('outputs', {}).get('deploy_changed')
            if changed not in ('true','false') or deploy != ('success' if changed == 'true' else 'skipped'):
                raise ValueError('unexpected deployment verification result')
            check_gate(needs, 'context', ['tooling', 'security'], ['coreml', 'release-tools'])
        elif sys.argv[1] == 'qualification':
            check_gate(needs, 'gate', [], ['build', 'package', 'installed', 'compatibility'])
        else:
            raise ValueError('unknown ci gate')
        return
    paths = build_paths()
    if os.environ.get('VALIDATION_TEST') or os.environ['GITHUB_EVENT_NAME'] in ('pull_request', 'pull_request_target'):
        scope = pr_scope(paths, os.environ.get('BASE_SHA', ''), os.environ.get('HEAD_SHA', ''))
    else:
        scope = change_scope(paths)
    with Path(os.environ['GITHUB_OUTPUT']).open('a') as output:
        output.write(f'deploy_only={str(scope == "deploy-only").lower()}\n')
        deploy_changed = paths is None or any(path == 'deploy' or path.startswith('deploy/') for path in paths)
        output.write(f'deploy_changed={str(deploy_changed).lower()}\n')
        output.write(f'native_required={str(scope == "full").lower()}\n')
        output.write(f'receiver_required={str(receiver_required(paths)).lower()}\n')
    message = 'Full native qualification required.' if scope == 'full' else f'Native qualification skipped for a {scope} change.'
    print(message)
    if summary := os.environ.get('GITHUB_STEP_SUMMARY'):
        with Path(summary).open('a') as output:
            print(message, file=output)


if __name__ == '__main__':
    main()
