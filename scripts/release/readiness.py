"""Inventory release prerequisites without changing GitHub or reading secret values."""

import argparse
import json
from pathlib import Path
import subprocess


SIGNING_SECRETS = {'SAVIOR_APPLE_P12_BASE64', 'SAVIOR_APPLE_PASSWORD_BASE64',
                   'SAVIOR_APPLE_API_BASE64', 'SAVIOR_MANIFEST_PRIVATE_BASE64',
                   'SAVIOR_MANIFEST_PUBLIC_BASE64'}


def gh_api(endpoint):
    return json.loads(subprocess.check_output(['gh', 'api', endpoint], text=True, timeout=30))


def inventory(repository, api=gh_api):
    prefix = f'repos/{repository}'
    checks = []

    def record(name, observed, expected):
        checks.append({'name': name, 'status': 'configured' if observed == expected else 'missing',
                       'observed': observed, 'expected': expected})

    def read(endpoint):
        try:
            return api(endpoint)
        except (subprocess.SubprocessError, OSError, ValueError) as error:
            checks.append({'name': endpoint, 'status': 'unknown', 'reason': type(error).__name__})
            return None

    main = read(prefix + '/commits/main')
    permissions = read(prefix + '/actions/permissions/workflow')
    if permissions is not None:
        record('default token permissions', permissions.get('default_workflow_permissions'), 'read')
        record('bot review publication', permissions.get('can_approve_pull_request_reviews'), True)
    immutable = read(prefix + '/immutable-releases')
    if immutable is not None:
        record('immutable releases', immutable.get('enabled'), True)
    security = read(prefix + '/private-vulnerability-reporting')
    if security is not None:
        record('private vulnerability reporting', security.get('enabled'), True)
    variables = read(prefix + '/actions/variables?per_page=100')
    if variables is not None:
        if variables.get('total_count', 0) > 100:
            checks.append({'name': 'repository variables', 'status': 'unknown', 'reason': 'inventory truncated'})
        else:
            public_key = any(item['name'] == 'SAVIOR_RELEASE_PUBLIC_KEY' and item.get('value', '').strip()
                             for item in variables.get('variables', []))
            record('release public key', public_key, True)
    for name in ['release', 'marketplace']:
        environment = read(prefix + '/environments/' + name)
        if environment is not None:
            record(name + ' approval', any(rule.get('type') == 'required_reviewers' and rule.get('reviewers')
                                          for rule in environment.get('protection_rules', [])), True)
    # Values are never requested. Availability does not prove credential validity.
    secrets = read(prefix + '/environments/release/secrets?per_page=100')
    if secrets is not None:
        names = {item['name'] for item in secrets.get('secrets', [])}
        for name in sorted(SIGNING_SECRETS):
            record(name + ' in release environment', name in names, True)
    checks.extend({'name': name, 'status': 'unverified'} for name in [
        'trusted conditional review policy accepted on github',
        'native source review and loader migration',
        'signed canaries on every supported target',
        'final signed public-download and installed-client evidence',
        'end-to-end submission deadline on supported hardware',
        'upgrade rollback uninstall and consent acceptance',
    ])
    return {'repository': repository, 'main': main.get('sha') if main else None,
            'ready': False, 'checks': checks,
            'limits': 'configuration presence is not signing, runtime, or release qualification'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repository')
    parser.add_argument('--output', type=Path, default=Path('.cache/release-readiness.json'))
    args = parser.parse_args()
    repository = args.repository or subprocess.check_output(
        ['gh', 'repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], text=True).strip()
    report = inventory(repository)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + '\n')
    print(f'release readiness evidence: {args.output}')
    print('not release qualified; inspect missing and unverified prerequisites')
    raise SystemExit(1)


if __name__ == '__main__':
    main()
