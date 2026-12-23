"""Local inference estimates and immutable, revision-bound spending quotes."""
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time
import zipfile

from model_catalog import output_limit


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def configuration():
    from result_cache import SOURCES, source_identity
    root = Path(__file__).parent
    files = [root/name for name in sorted(set(SOURCES) | {'run_ci.py', 'preflight.py', 'cost_policy.py', 'requirements.txt'})]
    files.extend(sorted(root.glob('*.cjs')))
    files.append(root.parent.parent/'.github/workflows/adversarial-review.yml')
    files.append(root.parent.parent/'.github/workflows/pr-validation.yml')
    return digest({str(p.relative_to(root.parent.parent)): source_identity(p) for p in files})


def item(name, inputs, outputs, role='elephant'):
    from model_catalog import selected, cost, reserved_input_tokens
    model = selected(role)
    attempts = 3 * model.get('json_attempts', 1)
    return {'phase': name, 'role': role, 'calls': len(inputs)*attempts,
            'estimated_nanodollars': sum(cost(model, n, outputs) for n in inputs),
            'reserved_nanodollars': sum(attempts*cost(model, reserved_input_tokens(model, n), outputs) for n in inputs)}


def estimate(manifest):
    chunks = manifest['chunks']
    fresh = [c for c in chunks if not c.get('cached_assessment')]
    items = []
    assessment = [c['input_tokens'] for c in fresh]
    from model_catalog import input_capacity, selected
    verification = [c.get('verification_input_units', input_capacity('verification')) for c in fresh]
    for role in ('correctness', 'security', 'compatibility'):
        model = selected(role)
        verifier = selected('verification')
        for suffix, expanded in [('', False), (' retry', True)]:
            if not expanded or output_limit(model, expanded=True) > output_limit(model):
                items.append(item(role+suffix, assessment, output_limit(model, expanded=expanded), role))
            if not expanded or output_limit(verifier, expanded=True) > output_limit(verifier, 'verification'):
                items.append(item(role+' verification'+suffix, verification*2,
                                  output_limit(verifier, 'verification', expanded=expanded), 'verification'))
    return items


def sizing(manifest):
    from egm import FOCUS
    from review_plan import feasible
    if not manifest['chunks'] or any('input_tokens' not in c for c in manifest['chunks']):
        return {'complete_evidence': False, 'chunks': len(manifest['chunks']), 'count_method': 'unavailable'}
    items = estimate(manifest)
    return {'complete_evidence': feasible(manifest), 'chunks': len(manifest['chunks']),
            'count_method': manifest.get('token_count_method', 'utf8_bytes_plus_template_allowance_estimate'),
            'first_pass_nanodollars': sum(i['estimated_nanodollars'] for i in items if i['phase'] in FOCUS),
            'retry_scenario_nanodollars': sum(i['estimated_nanodollars'] for i in items),
            'input_units': sum(c['input_tokens'] for c in manifest['chunks'])}


def qualification_estimate():
    from qualify import CASES, fixture
    from adversarial_review import review_diff, review_messages
    from evidence import locations
    from review_plan import verification_bound
    from bedrock_client import estimate_input_units
    from egm import FOCUS
    chunks = []
    for i, case in enumerate(CASES):
        diff, path = fixture(i, case)
        prompt = review_messages(diff, [path], '', list(locations(diff).values()),
                                 supporting_context='\nReviewer focus: '+max(FOCUS.values(), key=len))
        chunks.append({'input_tokens': estimate_input_units(prompt), 'verification_input_units': verification_bound(prompt)})
    for strategy in ('baseline', 'adaptive'):
        for disposition in ('APPROVE', 'REQUEST_CHANGES'):
            fixtures = [fixture(i, c) for i, c in enumerate(CASES) if c[3] == disposition]
            from source_graph import snapshots, fixture_snapshots
            fixture_diff = ''.join(d for d, _ in fixtures)
            token = snapshots.set(fixture_snapshots(fixture_diff))
            try:
                plan = review_diff(fixture_diff, [f for _, f in fixtures], strategy=strategy, dry_run=True)
            finally:
                snapshots.reset(token)
            chunks.extend(plan['manifest']['chunks'])
    items = estimate({'chunks': chunks})
    from model_catalog import selected as selected_model, cost, reserved_input_tokens
    first_model = selected_model('correctness')
    first_call = cost(first_model, reserved_input_tokens(first_model, chunks[0]['input_tokens']), output_limit(first_model)) if chunks else 0
    return {'phase': 'qualification',
            'calls': sum(i['calls'] for i in items),
            'estimated_nanodollars': sum(i['estimated_nanodollars'] for i in items if i['phase'] in FOCUS),
            'reserved_nanodollars': sum(i['reserved_nanodollars'] for i in items),
            'first_call_reserved_nanodollars': first_call}


def candidate_strategy(manifests):
    from review_plan import feasible, PlanningError
    preference = os.environ.get('REVIEW_PLAN_PREFERENCE', 'cheapest')
    if preference not in ('cheapest', 'baseline'):
        raise PlanningError('unknown review plan preference')
    if preference == 'baseline':
        if not feasible(manifests.get('baseline', {})):
            raise PlanningError('per-file baseline is infeasible')
        return 'baseline'
    options = [name for name in ('baseline', 'adaptive') if feasible(manifests.get(name, {}))]
    if not options:
        raise PlanningError('no feasible review plan')
    return min(options, key=lambda name: (sizing(manifests[name])['first_pass_nanodollars'], name))


def qualified_strategy(manifests, qualification):
    from review_plan import feasible, PlanningError
    preference = os.environ.get('REVIEW_PLAN_PREFERENCE', 'cheapest')
    if preference not in ('cheapest', 'baseline'):
        raise PlanningError('unknown review plan preference')
    if preference == 'baseline' and not feasible(manifests.get('baseline', {})):
        raise PlanningError('per-file baseline is infeasible')
    if not qualification or not qualification.get('qualified'):
        return None
    options = [name for name, result in qualification.get('comparison', {}).items()
               if result.get('passed') is True and feasible(manifests.get(name, {}))]
    if preference == 'baseline':
        if 'baseline' not in options:
            raise PlanningError('per-file baseline did not pass qualification')
        return 'baseline'
    if not options:
        raise PlanningError('no qualified feasible plan')
    return min(options, key=lambda name: (sizing(manifests[name])['first_pass_nanodollars'], name))


def plan_digest(manifest):
    return digest({**manifest, 'chunks': [{k: v for k, v in c.items() if k != 'cached_assessment'}
                                        for c in manifest['chunks']]})


def execution_strategy(quote, manifests, qualification):
    validate(quote)
    selected = quote.get('strategy')
    if selected is None or selected not in manifests:
        raise ValueError('qualification required; execution quote unavailable')
    if (quote['binding']['qualification'] != digest(qualification_identity(qualification))
            or quote['binding']['plans'][selected] != plan_digest(manifests[selected])):
        raise ValueError('quoted plan or qualification changed')
    if not qualification.get('comparison', {}).get(selected, {}).get('passed'):
        raise ValueError('quoted strategy is not qualified')
    return selected


def qualification_identity(qualification):
    if qualification is None:
        return None
    return {k: v for k, v in qualification.items() if k not in ('budget', 'cache_hit')}


def create(manifests, summary, qualification, *, now=None, qualify_inline=None):
    from review_plan import require_feasible
    from egm import FOCUS
    require_feasible(manifests)
    from model_catalog import manifest, selected as selected_model, cost, reserved_input_tokens
    routing = manifest()
    if os.environ['AWS_REGION'] != 'us-east-1':
        raise ValueError('unsupported_pricing')
    now = int(time.time() if now is None else now)
    inline = (os.environ.get('QUALIFY_ROUTING') == 'true') if qualify_inline is None else bool(qualify_inline)
    selected = qualified_strategy(manifests, qualification)
    planned = selected or candidate_strategy(manifests)
    review_items = estimate(manifests[planned])
    first_model = selected_model('correctness')
    qualification_info = None
    if selected:
        items = [{'phase': 'qualification', 'calls': 0, 'estimated_nanodollars': 0, 'reserved_nanodollars': 0},
                 *review_items]
        first_chunk = next((c for c in manifests[selected]['chunks'] if not c.get('cached_assessment')), None)
        next_reservation = (cost(first_model, reserved_input_tokens(first_model, first_chunk['input_tokens']), output_limit(first_model))
                            if first_chunk is not None else 0)
        estimated_total = sum(i['estimated_nanodollars'] for i in review_items if i['phase'] in FOCUS)
    else:
        qualification_info = qualification_estimate()
        if inline:
            items = [{k: qualification_info[k] for k in ('phase', 'calls', 'estimated_nanodollars', 'reserved_nanodollars')},
                     *review_items]
            next_reservation = qualification_info['first_call_reserved_nanodollars']
            estimated_total = (qualification_info['estimated_nanodollars']
                               + sum(i['estimated_nanodollars'] for i in review_items if i['phase'] in FOCUS))
        else:
            items = list(review_items)
            next_reservation = 0
            estimated_total = sum(i['estimated_nanodollars'] for i in review_items if i['phase'] in FOCUS)
    binding = {'repository': os.environ['GITHUB_REPOSITORY'], 'pr': int(os.environ['PR_NUMBER']),
               'base': os.environ['BASE_SHA'], 'head': os.environ['HEAD_SHA'], 'configuration': configuration(),
               'model': 'elephant-goldfish', 'region': os.environ['AWS_REGION'],
               'routing': routing, 'pricing': {n: m['pricing'] for n, m in routing['models'].items()},
               # Cache availability changes remaining cost, not the quoted evidence.
               'qualification': digest(qualification_identity(qualification)),
               'plans': {s: plan_digest(m) for s, m in manifests.items()}}
    maximum = sum(i['reserved_nanodollars'] for i in items)
    quote = {'schema': 3, 'binding': binding, 'issued_at': now, 'expires_at': now+86400,
             'phase': 'review' if selected else 'qualification_required',
             'review_focus': FOCUS,
             'qualify_inline': bool(inline and not selected),
             'projection_informational': True, 'next_call_reserved_nanodollars': next_reservation,
             'review_sizing': {name: sizing(m) for name, m in manifests.items()},
             **({'qualification_estimate': qualification_info} if qualification_info is not None else {}),
             'items': items, 'strategy': selected, 'chunks': len(manifests[selected]['chunks']) if selected else 0,
             'cached_assessments': sum(bool(c.get('cached_assessment')) for c in manifests[selected]['chunks']) if selected else 0,
             'estimated_nanodollars': estimated_total,
             'projected_nanodollars': maximum,
             'pilot_committed_nanodollars': summary['pilot_committed_nanodollars']}
    quote['id'] = digest(quote)
    return quote


def apply_policy(quote, allowance):
    from cost_policy import check
    from budget import BudgetExhausted
    quote = {**quote, 'policy': allowance, 'blocked_reason': None}
    if quote.get('phase') == 'qualification_required' and not quote.get('qualify_inline'):
        quote['blocked_reason'] = 'qualification_required'
    else:
        try:
            check(quote['next_call_reserved_nanodollars'], allowance)
        except BudgetExhausted:
            quote['blocked_reason'] = 'cost_limit'
    quote['id'] = digest({k:v for k,v in quote.items() if k != 'id'})
    return quote


def validate(quote, *, now=None):
    now = int(time.time() if now is None else now)
    if (quote.get('schema') != 3 or quote.get('id') != digest({k:v for k,v in quote.items() if k != 'id'})
            or quote.get('projection_informational') is not True
            or type(quote.get('next_call_reserved_nanodollars')) is not int or quote['next_call_reserved_nanodollars'] < 0
            or type(quote.get('issued_at')) is not int or type(quote.get('expires_at')) is not int
            or quote['expires_at']-quote['issued_at'] != 86400 or not quote['issued_at'] <= now < quote['expires_at']):
        raise ValueError('quote expired or invalid')


def inspect_archive(data):
    if len(data) > 1_000_000:  # 1 MB quote archive limit
        raise ValueError('quote archive too large')
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if archive.namelist() != ['quote.json'] or archive.getinfo('quote.json').file_size > 100_000:  # 100 kB quote limit
            raise ValueError('invalid quote archive')
        quote = json.loads(archive.read('quote.json'))
    validate(quote)
    return quote


if __name__ == '__main__':
    print(json.dumps(inspect_archive(sys.stdin.buffer.read(1_000_001))))
