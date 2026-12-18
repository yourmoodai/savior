"""Coordinate frozen discovery and read-only CI artifacts."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def pull_request_run(event_name, event):
    return event_name in ('pull_request', 'pull_request_target') or (
        event_name == 'workflow_dispatch' and bool((event.get('inputs') or {}).get('pr_number')))


def package_attempt(repository, run):
    # A later installed check can complete qualification without rebuilding the package.
    pages = json.loads(subprocess.check_output([
        'gh', 'api', '--paginate', '--slurp',
        f"repos/{repository}/actions/runs/{run['id']}/jobs?filter=latest&per_page=100",
    ], text=True))
    producers = [job for page in pages for job in page['jobs'] if job['name'] == 'package']
    if len(producers) != 1:
        raise SystemExit('missing or ambiguous qualification package')
    job = producers[0]
    if (job['conclusion'] != 'success' or job['run_id'] != run['id']
            or job['head_sha'] != run['head_sha'] or not 1 <= job['run_attempt'] <= run['run_attempt']):
        raise SystemExit('unverified qualification package')
    return str(job['run_attempt'])


def main():
    event_name = os.environ['GITHUB_EVENT_NAME']
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    latest = pull_request_run(event_name, event)
    if sys.argv[1:] == ['plan']:
        candidate_run = os.environ['GITHUB_RUN_ID']
        candidate_attempt = os.environ['GITHUB_RUN_ATTEMPT']
        if os.environ['GITHUB_EVENT_NAME'] in ('schedule', 'workflow_dispatch') and os.environ.get('COMPATIBILITY_STANDALONE') == 'true':
            repository = os.environ['GITHUB_REPOSITORY']
            branch = os.environ['DEFAULT_BRANCH']
            runs = json.loads(subprocess.check_output(['gh', 'api', '--method', 'GET',
                f'repos/{repository}/actions/workflows/qualification.yml/runs',
                '-f', f'branch={branch}', '-f', 'status=success', '-f', 'per_page=20'], text=True))
            matching = [run for run in runs['workflow_runs'] if run['head_sha'] == os.environ['GITHUB_SHA']
                        and run['event'] != 'pull_request' and run['head_repository']['full_name'] == repository]
            if not matching:
                raise SystemExit('no qualified candidate at this revision; run release qualification first')
            candidate_run = str(matching[0]['id'])
            candidate_attempt = package_attempt(repository, matching[0])
        subprocess.run(['node', 'scripts/release/compatibility-inventory.mjs', 'latest' if latest else 'discover',
                        '.cache/compatibility/inventory.json'], check=True)
        matrix = subprocess.check_output(['node', 'scripts/release/compatibility-inventory.mjs', 'matrix',
                                          '.cache/compatibility/inventory.json'], text=True).strip()
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            output.write(f'matrix={matrix}\ncandidate_run={candidate_run}\ncandidate_attempt={candidate_attempt}\n')
    elif sys.argv[1:] == ['report']:
        inventory = json.loads(Path('.cache/compatibility/inventory.json').read_text())
        if (inventory.get('selection') == 'latest') != latest:
            raise SystemExit('compatibility inventory does not match workflow scope')
        candidates = list(Path('.cache/release').glob('savior-*.zip'))
        if len(candidates) != 1:
            raise SystemExit('exactly one candidate archive required')
        with candidates[0].open('rb') as source:
            candidate = hashlib.file_digest(source, 'sha256').hexdigest()
        result = subprocess.run(['node', 'scripts/release/compatibility-report.mjs',
            '.cache/compatibility/inventory.json', '.cache/compatibility/assessments', candidate,
            '.cache/compatibility/compatibility.json'], check=False)
        summary = Path('.cache/compatibility/compatibility.json.md')
        if summary.exists() and os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as output:
                output.write(summary.read_text())
        raise SystemExit(result.returncode)
    else:
        raise SystemExit('usage: compatibility-ci.py plan|report')


if __name__ == '__main__':
    main()
