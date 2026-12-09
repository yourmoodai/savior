"""Statically named accesses to imported Python namespaces."""
from functools import lru_cache
import json
from pathlib import Path
import posixpath
import re
import sys

from native_loader import unambiguous_checkout


FILE_IMPORT = b"""
_root = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location('_name', _root.parent / '_path')
_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_module)
"""

DECORATOR_LINES = b"""
_tree = ast.parse(_source)
return sorted({min([_node.lineno, *[_d.lineno for _d in getattr(_node, 'decorator_list', [])]]) - 1
               for _node in _tree.body} - {0})
"""


RESEARCH = 'tools/review_routing_research/'
REVIEWER = 'tools/adversarial_reviewer/'


@lru_cache(maxsize=1)
def qualified_initializers():
    """Reviewed module sources that initialize the two archived research trials."""
    return json.loads(Path(__file__).with_name('research_import_inputs.json').read_text())


def known_research_environment(snapshot, path):
    if path not in {RESEARCH + name for name in ('cost_calibration.py', 'live_packing.py', 'packing.py')}:
        return False
    inputs = qualified_initializers()
    if snapshot.blob_ids is None or not all(snapshot.blob_ids.get(source) in blobs for source, blobs in inputs.items()):
        return False
    # These are the only local import roots used during the qualified setup.
    # Reject shadow packages, extension modules, cached bytecode and startup hooks.
    protected = {posixpath.basename(p)[:-3] for p in inputs} | sys.stdlib_module_names | {'sitecustomize', 'usercustomize'}
    for entry in snapshot.files:
        for prefix in ('', RESEARCH, REVIEWER):
            if not entry.startswith(prefix):
                continue
            relative = entry[len(prefix):].casefold()
            if not relative.endswith(('.py', '.pyw', '.pth', '.pyc', '.pyd', '.so')):
                continue
            first = relative.split('/')[0]
            if first == '__pycache__' or first.endswith(('.pth', '.pyc', '.pyd', '.so')):
                return False
            if first.split('.')[0] in protected and entry not in inputs:
                return False
    return True


@lru_cache(maxsize=2)
def pattern_statements(parser, pattern):
    return parser('python').parse(pattern).root_node.named_children


def syntax_bindings(statements, pattern, parser):
    """Match syntax including operators. Repeated placeholders must name the same binding."""
    expected = pattern_statements(parser, pattern)
    if len(statements) != len(expected):
        return None
    pending = list(zip(expected, statements))
    bindings = {}
    while pending:
        template, actual = pending.pop()
        if template.type != actual.type:
            return None
        key = template.text
        if template.type == 'identifier' and key.startswith(b'_') and not key.startswith(b'__'):
            value = actual.text
        elif template.type == 'string':
            literal = re.fullmatch(rb"""(['"])([\w/.-]+)\1""", actual.text)
            if not literal:
                return None
            key, value = key[1:-1], literal[2]
            if not key.startswith(b'_') and key != value:
                return None
        else:
            if template.child_count != actual.child_count or not template.child_count and key != actual.text:
                return None
            pending.extend(zip(template.children, actual.children))
            continue
        if bindings.setdefault(key, value) != value:
            return None
    return bindings


def stdlib_available(snapshot, names):
    """Conservatively check every tracked import location and checkout alias."""
    if not unambiguous_checkout(snapshot):
        return False
    for path in snapshot.files:
        parts = path.casefold().split('/')
        if ('__pycache__' in parts or parts[-1].endswith(('.pyc', '.pyo', '.pth'))
                or any(part in names for part in parts[:-1]) or parts[-1].split('.')[0] in names):
            return False
    return True


def literal_preamble(stmt, walk):
    if stmt.type in ('import_statement', 'import_from_statement'):
        return not any(n.type == 'wildcard_import' for n in walk(stmt))
    if stmt.type != 'expression_statement' or len(stmt.named_children) != 1:
        return False
    expr = stmt.named_children[0]
    if (expr.type == 'assignment' and expr.child_by_field_name('left').type == 'identifier'
            and expr.child_by_field_name('type') is None):
        expr = expr.child_by_field_name('right')
    return expr is not None and expr.type in ('string', 'integer') and not any(
        n.type == 'interpolation' for n in walk(expr))


def file_loader_sites(root, snapshot, path, walk, parser):
    """Bind the adjacent spec, module and execution statements to one regular Git blob."""
    if b'spec_from_file_location' not in root.text or not stdlib_available(snapshot, {'importlib', 'pathlib'}):
        return {}
    statements = [n for n in root.named_children if n.type != 'comment']
    start = next((i for i, n in enumerate(statements) if not literal_preamble(n, walk)), len(statements))
    loader = statements[start:start+4]
    bindings = syntax_bindings(loader, FILE_IMPORT, parser)
    if not bindings or not posixpath.dirname(path):
        return {}
    parts = bindings[b'_path'].decode().split('/')
    if any(part in ('', '.', '..') for part in parts) or not parts[-1].endswith('.py'):
        return {}
    target = posixpath.join(posixpath.dirname(posixpath.dirname(path)), *parts)
    protected = {b'__file__', b'Path', b'importlib', bindings[b'_root'], bindings[b'_spec'], bindings[b'_module']}
    expected = {b'import importlib.util', b'from pathlib import Path'}
    prefix = statements[:start]
    if target not in snapshot.files or len(protected) != 6 or {n.text for n in prefix} & expected != expected:
        return {}
    extra_imports = any(n.type in ('import_statement', 'import_from_statement') and n.text not in expected for n in prefix)
    if not known_research_environment(snapshot, path):
        if extra_imports or not stdlib_available(snapshot, sys.stdlib_module_names | {'sitecustomize', 'usercustomize'}):
            return {}
        # exec_module preserves the caller's import roots. Without an established
        # search path a sibling of the target cannot stand in for an absolute import.
        loaded = parser('python').parse(snapshot.read(target).encode()).root_node
        if any(n.type in ('import_statement', 'import_from_statement', 'future_import_statement') for n in walk(loaded)):
            return {}
    if any(n.type == 'identifier' and n.text in protected for entry in prefix
           if entry.text not in expected for n in walk(entry)):
        return {}
    if any(n.type == 'identifier' and n.text == bindings[b'_spec'] for entry in statements[start+4:] for n in walk(entry)):
        return {}
    return {n: target for stmt in loader for n in walk(stmt) if n.type == 'identifier' and n.text == b'importlib'}


def decorator_lookup_sites(root, snapshot, path, walk, parser):
    """Resolve the optional decorator list only on nodes from the immediately preceding parse."""
    if (b'decorator_list' not in root.text or not stdlib_available(snapshot, {'ast'})
            or not known_research_environment(snapshot, path)):
        return set()
    imports = [n for n in root.named_children if n.type == 'import_statement' and n.text == b'import ast']
    if len(imports) != 1:
        return set()
    allowed = {n for n in walk(imports[0]) if n.type == 'identifier'}
    sites = set()
    for stmt in walk(root):
        if stmt.type != 'return_statement' or stmt.prev_named_sibling is None:
            continue
        previous = stmt.prev_named_sibling
        bindings = syntax_bindings([previous, stmt], DECORATOR_LINES, parser)
        if not bindings or len({b'ast', b'getattr', *(bindings[key] for key in (b'_tree', b'_source', b'_node', b'_d'))}) != 6:
            continue
        allowed.update(n for n in walk(previous) if n.type == 'identifier' and n.text == b'ast')
        sites.update(n for n in walk(stmt) if n.type == 'identifier' and n.text == b'getattr')
    if any(n.type == 'wildcard_import' or n.type == 'identifier' and n.text in (b'ast', b'getattr')
           and n not in allowed and n not in sites for n in walk(root)):
        return set()
    return sites


def passive_decorators(root, files, path, walk):
    """Recognize standard wrappers whose application never invokes the target."""
    allowed = {'staticmethod', 'classmethod'}
    if any(n.type == 'import_statement' and n.text == b'import unittest' for n in root.named_children):
        prefix = path.rpartition('/')[0]
        if not any(p in files for folder in {'', prefix} for leaf in ('unittest.py', 'unittest/__init__.py')
                   for p in [(folder+'/' if folder else '')+leaf]):
            allowed.add('unittest')
    # A binding or non-attribute use invalidates this optimization module-wide.
    for n in walk(root):
        if n.type != 'identifier' or n.text.decode() not in allowed:
            continue
        owner = n.parent
        if owner.type == 'decorator':
            continue
        if n.text == b'unittest' and (owner.type == 'dotted_name' and (owner.parent.text == b'import unittest'
                                      or owner.parent.type == 'import_from_statement' and owner.parent.child_by_field_name('module_name') == owner)
                                      or owner.type == 'attribute' and owner.child_by_field_name('object') == n
                                      and owner.parent.type not in ('assignment', 'augmented_assignment', 'delete_statement')):
            continue
        allowed.discard(n.text.decode())
    return allowed


def passive_definition(node, allowed):
    if node.type != 'decorated_definition':
        return True
    for wrapper in (n for n in node.named_children if n.type == 'decorator'):
        value = wrapper.named_children[0]
        if value.type == 'identifier' and value.text.decode() in allowed & {'staticmethod', 'classmethod'}:
            continue
        function = value.child_by_field_name('function')
        if ('unittest' in allowed and value.type == 'call' and function is not None
                and function.text in (b'unittest.skipIf', b'unittest.skipUnless')):
            continue
        return False
    return True


def namespace_accesses(members, alias):
    """Return referenced bindings and possible members if a binding is a class."""
    selected = {}
    for node in members:
        if node.type != 'identifier' or node.text.decode() != alias:
            continue
        parent = node.parent
        if parent.type == 'attribute' and parent.child_by_field_name('attribute') == node:
            continue
        if parent.type != 'attribute' or parent.child_by_field_name('object') != node:
            return None
        attr = parent.child_by_field_name('attribute').text.decode()
        if attr.startswith('__'):
            return None
        methods = selected.setdefault(attr, set())
        use = parent.parent
        if use.type == 'attribute' and use.child_by_field_name('object') == parent:
            methods.add(use.child_by_field_name('attribute').text.decode())
            continue
        if use.type == 'call' and use.child_by_field_name('function') == parent:
            assignment = use.parent
            target = assignment.child_by_field_name('left')
            if assignment.type == 'assignment' and target.type == 'identifier' and assignment.child_by_field_name('right') == use:
                for ref in members:
                    if ref.type != 'identifier' or ref.text != target.text or ref == target:
                        continue
                    access = ref.parent
                    if access.type == 'attribute' and access.child_by_field_name('object') == ref:
                        methods.add(access.child_by_field_name('attribute').text.decode())
                    else:
                        methods.add('*')
                continue
        methods.add('*')
    return selected


def namespace_alias(node):
    if node.type != 'import_statement':
        return None
    names = node.children_by_field_name('name')
    if len(names) != 1:
        return None
    original = names[0].child_by_field_name('name') or names[0]
    if b'.' in original.text:
        return None
    return (names[0].child_by_field_name('alias') or original).text.decode()
