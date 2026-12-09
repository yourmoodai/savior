"""Measure validation wall time and unweighted runner minutes for exact PR revisions."""
import argparse
from datetime import datetime
import json
from math import ceil
import re
from statistics import median
import subprocess


def pages(path, field=None):
    raw = subprocess.check_output(['gh', 'api', '--paginate', '--slurp', path], text=True)
    return [row for page in json.loads(raw) for row in (page[field] if field else page)]


def timestamp(value):
    return datetime.fromisoformat(value)


def measure(repo, pr, head, base, scope):
    if not (pr.isdecimal() and all(re.fullmatch('[0-9a-f]{40}', sha) for sha in (head, base))):
        raise ValueError('expected PR number and full head and base commit IDs')
    prefix = f'repos/{repo}'
    workflow = prefix + '/actions/workflows/'
    preflight = pages(workflow + f'pr-preflight.yml/runs?event=pull_request&head_sha={head}&per_page=100', 'workflow_runs')
    preflight = [r for r in preflight if any(
        str(p['number']) == pr and p['base']['sha'] == base and p['head']['sha'] == head
        for p in r['pull_requests'])]
    title = f'pr validation #{pr} {head} {base}'
    candidates = pages(workflow + f'pr-validation.yml/runs?event=workflow_dispatch&head_sha={base}&per_page=100', 'workflow_runs')
    validation = [r for r in candidates if r['display_title'] == title or
                  re.fullmatch(re.escape(title) + r' local [1-9]\d*', r['display_title'])]
    urls = {run['html_url'] for run in validation}
    statuses = []
    bound = False
    pull_url = f'https://github.com/{repo}/pull/{pr}'
    history = pages(prefix + f'/commits/{head}/statuses?per_page=100')
    for item in sorted(history, key=lambda s: s['id']):
        if item['context'] != 'pr readiness':
            continue
        target = (item['target_url'] or '').split('/attempts/')[0]
        if target == pull_url:
            if bound and item['state'] != 'success':
                statuses.append(item)
        else:
            bound = target in urls
            if bound:
                statuses.append(item)
    latest = max(statuses, key=lambda s: s['id'], default=None)
    # A base change can leave an older green status on the same head.
    state = latest['state'] if latest else 'pending'
    runs = [*preflight, *validation]
    if not runs:
        raise ValueError('no CI events found for revision')
    started = min(timestamp(r['created_at']) for r in runs)
    elapsed = None
    if state == 'success':
        last_block = max((s['id'] for s in statuses if s['state'] != 'success'), default=0)
        ended = min(timestamp(s['created_at']) for s in statuses if s['id'] > last_block)
        elapsed = (ended - started).total_seconds()
    seconds = 0
    for run in runs:
        jobs = pages(prefix + f"/actions/runs/{run['id']}/jobs?filter=all&per_page=100", 'jobs')
        for job in jobs:
            if job['runner_id'] and job['started_at'] and job['completed_at'] and job['conclusion'] != 'skipped':
                seconds += (timestamp(job['completed_at']) - timestamp(job['started_at'])).total_seconds()
    return dict(pr=int(pr), head=head, base=base, scope=scope, state=state, seconds_to_green=elapsed,
                completed_runner_minutes=round(seconds / 60, 2), validation_runs=len(validation),
                failed_attempts=len({s['target_url'] for s in statuses if s['state'] in ('failure', 'error')}))


def summarize(rows):
    groups = {}
    for scope in sorted({r['scope'] for r in rows}):
        sample = [r for r in rows if r['scope'] == scope]
        completed = sorted(r['seconds_to_green'] for r in sample if r['state'] == 'success')
        groups[scope] = dict(total=len(sample), green=len(completed),
                             pending=sum(r['state'] == 'pending' for r in sample),
                             failed=sum(r['state'] in ('failure','error') for r in sample),
                             median_seconds=median(completed) if completed else None,
                             p90_seconds=completed[ceil(len(completed) * .9) - 1] if completed else None,
                             completed_runner_minutes=round(sum(r['completed_runner_minutes'] for r in sample), 2))
    return groups


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', default='yourmoodai/savior')
    parser.add_argument('--revision', nargs=4, required=True, action='append', metavar=('PR','HEAD','BASE','SCOPE'))
    args = parser.parse_args()
    rows = [measure(args.repo, *spec) for spec in args.revision]
    print(json.dumps({'revisions': rows, 'groups': summarize(rows)}, indent=2))
