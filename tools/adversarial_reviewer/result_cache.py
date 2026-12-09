"""Reuse validated assessments from trusted workflow artifacts, never approvals."""
import ast
import hashlib
import json
import os
from pathlib import Path
import time
import zipfile

ROOT = Path(__file__).parent
ASSESSMENT_SOURCES = (
    'result_cache.py', 'adversarial_review.py', 'adaptive_review.py', 'chunk_plan.py',
    'source_graph.py', 'source_context.py', 'python_evidence.py', 'javascript_evidence.py',
    'native_loader.py', 'research_import_inputs.json', 'lockfile_evidence.py',
    'rust_evidence.py', 'rust_macros.py', 'review_plan.py',
    'verification.py', 'requirements.txt', 'bedrock_client.py', 'prompt_profiles.py',
    'evidence.py', 'runtime_facts.py', 'qualify.py', 'evaluate_model.py',
    'model_catalog.py', 'models.json', 'routing.json', 'egm.py', 'chat_transport.py',
)
POLICY_SOURCES = ('budget.py', 'cost_policy.py', 'quote.py', 'reporting.py')
SOURCES = ASSESSMENT_SOURCES + POLICY_SOURCES


def behavioral_source_identity(path):
    if path.name == 'models.json':
        data = json.loads(path.read_text())
        models = {n: {k: v for k, v in m.items() if k != 'pricing'} for n, m in data.get('models', {}).items()}
        return json.dumps({**data, 'models': models}, sort_keys=True)
    return source_identity(path)


def fingerprint():
    from source_graph import analyzer_versions
    identity = {'sources': {name: behavioral_source_identity(ROOT / name) for name in ASSESSMENT_SOURCES},
                'analyzers': analyzer_versions()}
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def source_identity(path):
    """Comments do not alter Python behavior; literals and docstrings still do."""
    if path.suffix == '.py':
        return ast.dump(ast.parse(path.read_text()), include_attributes=False)
    return path.read_text()


def key(kind, payload):
    return hashlib.sha256(json.dumps([kind, fingerprint(), payload], sort_keys=True).encode()).hexdigest()


def directory():
    path = os.environ.get('REVIEW_RESULT_CACHE')
    return Path(path) if path else None


def get(identity, ttl=None):
    root = directory()
    if root is None or os.environ.get('REVIEW_CACHE_DISABLED') == 'true':
        return None
    try:
        path = root / (identity + '.json')
        if path.stat().st_size > 1_000_000:  # 1 MB per cached assessment
            return None
        item = json.loads(path.read_text())
        elapsed = time.time() - item['created']
        if item['key'] != identity or elapsed < 0 or (ttl is not None and elapsed > ttl):
            return None
        return item['value']
    except (OSError, ValueError, TypeError, KeyError):
        return None


def put(identity, value):
    root = directory()
    if root is None or os.environ.get('REVIEW_CACHE_DISABLED') == 'true':
        return
    root.mkdir(parents=True, exist_ok=True)
    data = json.dumps({'key': identity, 'created': time.time(), 'value': value})
    if len(data.encode()) > 1_000_000:
        return
    temporary = root / (identity + '.tmp')
    temporary.write_text(data)
    temporary.replace(root / (identity + '.json'))


def restore(archives, *, max_age=7*86400):
    root = directory()
    if root is None:
        return
    root.mkdir(parents=True, exist_ok=True)
    total = 0
    for archive in archives:
        try:
            with zipfile.ZipFile(archive) as zipped:
                for entry in zipped.infolist():
                    name = entry.filename
                    if len(name) != 69 or not name.endswith('.json') or any(c not in '0123456789abcdef' for c in name[:-5]):
                        continue
                    total += entry.file_size
                    if total > 20_000_000:  # 20 MB restored cache limit
                        return
                    if entry.file_size > 1_000_000:
                        continue
                    data = zipped.read(entry)
                    item = json.loads(data)
                    elapsed = time.time()-item['created']
                    if item['key'] != name[:-5] or elapsed < 0 or (max_age is not None and elapsed > max_age):
                        continue
                    # Newest trusted artifact wins; cache corruption is a miss.
                    if not (root / name).exists():
                        (root / name).write_bytes(data)
        except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile):
            continue


def measure(kind, **values):
    root = directory()
    if root is not None:
        root.mkdir(parents=True, exist_ok=True)
        with (root.parent / 'usage.jsonl').open('a') as output:
            output.write(json.dumps({'kind': kind, **values})+'\n')


def measurements():
    root = directory()
    result = {'cache_hits': 0, 'model_calls': 0, 'input_tokens': 0, 'output_tokens': 0}
    if root is None or not (root.parent / 'usage.jsonl').exists():
        return result
    for line in (root.parent / 'usage.jsonl').read_text().splitlines():
        event = json.loads(line)
        if event['kind'] == 'hit':
            result['cache_hits'] += 1
        if event['kind'] == 'call':
            result['model_calls'] += 1
            result['input_tokens'] += event.get('input_tokens', 0)
            result['output_tokens'] += event.get('output_tokens', 0)
    return result
