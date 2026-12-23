# /// script
# requires-python = ">=3.11"
# dependencies = ["jinja2==3.1.6", "tokenizers==0.23.3"]
# ///
"""Compare the frozen first-pass prompts in a hosted review report using Ergo's published tokenizer."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'adversarial_reviewer'))
from model_catalog import output_limit
from quote import digest, plan_digest

# Earlier quote digests did not include the role text. Keep those replays
# reproducible when the current reviewer changes its questions.
FOCUS = {
    'correctness': 'Prioritize correctness, failure paths and repository invariants.',
    'security': 'Prioritize privacy, authorization, trust boundaries and untrusted input.',
    'compatibility': 'Prioritize compatibility, regression coverage and observable behavior.',
}

TOKENIZER_REVISION = '6c3135eb42c8ef2ae46eb693e1a503f57432ff26'
FILES = {
    'tokenizer.json': 'c93b11a3d64e1cd925d2264178fce1741f31bf44d20ee1f2259ea2bdd01f8282',
    'chat_template.jinja': 'e97f1384e4a5379843a16a329a5eb049e1ee51d4018525bd96685cfe389e871a',
}


def token_counter(directory):
    from jinja2.sandbox import ImmutableSandboxedEnvironment
    from tokenizers import Tokenizer

    for name, expected in FILES.items():
        if hashlib.sha256((directory / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f'unexpected Ergo tokenizer file: {name}')
    tokenizer = Tokenizer.from_file(str(directory / 'tokenizer.json'))
    env = ImmutableSandboxedEnvironment(trim_blocks=True, lstrip_blocks=True, extensions=['jinja2.ext.loopcontrols'])
    template = env.from_string((directory / 'chat_template.jinja').read_text())
    def count(messages):
        prompt = template.render(messages=messages, tools=None, add_generation_prompt=True)
        return len(tokenizer.encode(prompt, add_special_tokens=False).ids)
    return count


def compare(archive, count):
    def read(name):
        members = [item for item in archive.infolist() if item.filename == name]
        if len(members) != 1 or members[0].file_size > 64_000_000:  # 64 MB per report member
            raise ValueError(f'missing, duplicate or oversized report member: {name}')
        return json.loads(archive.read(members[0]))

    quote = read('quote.json')
    binding = quote['binding']
    if quote['id'] != digest({k:v for k,v in quote.items() if k != 'id'}):
        raise ValueError('invalid frozen quote')
    questions = quote.get('review_focus', FOCUS)
    if (not isinstance(questions, dict) or set(questions) != set(FOCUS)
            or any(not isinstance(q, str) or not q.strip() or len(q) > 1024 for q in questions.values())):
        raise ValueError('invalid frozen role questions')
    route = binding['routing']
    if any(route['routing']['roles'].get(role) != 'amazon_ergo' for role in FOCUS):
        raise ValueError('expected Ergo for each first-pass role')
    model = route['models']['amazon_ergo']
    if model['model_id'] != 'us.amazon.ergo-1.0' or model['adapter'] != 'converse':
        raise ValueError('unsupported Ergo model or transport')
    prices = model['pricing']
    arms = {}
    primary = None
    for strategy in ('baseline', 'adaptive'):
        report = read(strategy+'-manifest.json')
        manifest = report['manifest']
        if report['commit_id'] != binding['head'] or plan_digest(manifest) != binding['plans'][strategy]:
            raise ValueError('manifest differs from the frozen quote')
        sizing = quote['review_sizing'][strategy]
        plan = manifest['review_plan']
        ids = sorted(plan['primary_evidence'])
        if not sizing['complete_evidence'] or not ids or len(set(ids)) != len(ids) or (primary is not None and ids != primary):
            raise ValueError('comparison requires complete plans for identical primary evidence')
        primary = ids
        tokens = calls = 0
        for item, chunk in zip(manifest['chunks'], plan['chunks'], strict=True):
            if item.get('cached_assessment'):
                raise ValueError('cached assessments confound the paired first-pass comparison')
            messages = chunk['messages']
            # The production reviewer inserts role focus immediately before the final response instruction.
            before, footer, after = messages[-1]['content'].rpartition('\nReturn JSON with "rationale"')
            if not footer or messages[-1]['role'] != 'user':
                raise ValueError('unsupported frozen assessment prompt')
            for role in FOCUS:
                focus = questions[role]
                focused = {**messages[-1], 'content':before+'\nReviewer focus: '+focus+footer+after}
                tokens += count([*messages[:-1], focused])
                calls += 1
        input_cost = tokens * prices['input_nanodollars']
        output_cap = calls * output_limit(model) * prices['output_nanodollars']
        arms[strategy] = {'chunks':len(plan['chunks']), 'fresh_first_pass_calls':calls,
            'quoted_first_pass_nanodollars':sizing['first_pass_nanodollars'], 'local_input_tokens':tokens,
            'input_only_nanodollars':input_cost, 'first_pass_at_output_cap_nanodollars':input_cost+output_cap}
    return {'repository':binding['repository'], 'pr':binding['pr'], 'head':binding['head'], 'base':binding['base'],
            'tokenizer_revision':TOKENIZER_REVISION, 'primary_evidence_ids':len(primary), 'arms':arms}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, epilog='Use tokenizer.json and chat_template.jinja from '
        f'Amazon-FMR/Ergo at {TOKENIZER_REVISION}. Results are local counts and projections, excluding retries and verification.')
    parser.add_argument('report', type=Path, help='downloaded adversarial-report ZIP')
    parser.add_argument('--tokenizer-dir', type=Path, required=True)
    args = parser.parse_args()
    counter = token_counter(args.tokenizer_dir)
    with ZipFile(args.report) as archive:
        print(json.dumps(compare(archive, counter), indent=2))
