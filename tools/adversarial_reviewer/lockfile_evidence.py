"""Exact npm lock records with shared structural metadata, never executed."""
import base64
import json
from pathlib import PurePosixPath
import re


def unique_members(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate json member')
        result[key] = value
    return result


def scoped_registry_pin(source, importer, name):
    """Identify a direct scoped dependency of a standalone npm root."""
    if not isinstance(name, str) or not re.fullmatch(r'@[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*', name):
        return None
    paths = source.files.keys() | getattr(source, 'excluded', ())
    parents = PurePosixPath(importer).parents
    if any(str(parent/file) in paths for parent in parents for file in
           ('.npmrc', 'npm-shrinkwrap.json', '.pnp.cjs', '.pnp.loader.mjs', 'node_modules')):
        return None
    if any('node_modules' in PurePosixPath(path).parts for path in paths):
        return None
    if any(str(parent/'package.json') in paths for parent in parents if parent != PurePosixPath('.')):
        return None
    try:
        manifest = json.loads(source.read('package.json'), object_pairs_hook=unique_members)
        lock = json.loads(source.read('package-lock.json'), object_pairs_hook=unique_members)
        root = lock['packages']['']
        if (lock['lockfileVersion'] != 3 or manifest['name'] != root['name'] or manifest['name'] == name
                or any(key in doc for doc in (manifest, root) for key in
                       ('workspaces', 'overrides', 'bundleDependencies', 'bundledDependencies'))
                or any(name in doc.get('optionalDependencies', {}) for doc in (manifest, root))
                or any(str(parent/'node_modules'/name) in lock['packages']
                       for parent in parents if parent != PurePosixPath('.'))):
            return None
        version = manifest['dependencies'][name]
        entry = lock['packages']['node_modules/'+name]
        if (not re.fullmatch(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}', version)
                or root['dependencies'][name] != version or entry['version'] != version
                or entry.get('link') or entry.get('inBundle') or entry.get('name', name) != name
                or entry['resolved'] != f'https://registry.npmjs.org/{name}/-/{name.split("/")[1]}-{version}.tgz'):
            return None
        algorithm, digest = entry['integrity'].split('-', 1)
        if algorithm == 'sha512' and len(base64.b64decode(digest, validate=True)) == 64:
            return version
    except (AttributeError, KeyError, TypeError, ValueError):
        pass
    return None


def object_members(source, start):
    decoder = json.JSONDecoder()
    cursor = start + 1
    while True:
        while source[cursor].isspace():
            cursor += 1
        if source[cursor] == '}':
            return
        key_start = cursor
        key, cursor = decoder.raw_decode(source, cursor)
        while source[cursor].isspace():
            cursor += 1
        if source[cursor] != ':':
            raise ValueError('invalid json member')
        cursor += 1
        while source[cursor].isspace():
            cursor += 1
        value_start = cursor
        _, cursor = decoder.raw_decode(source, cursor)
        yield key, key_start, value_start, cursor
        while source[cursor].isspace():
            cursor += 1
        if source[cursor] == ',':
            cursor += 1
        elif source[cursor] != '}':
            raise ValueError('invalid json separator')


def npm_records(path, source):
    if PurePosixPath(path).name != 'package-lock.json':
        return None

    try:
        parsed = json.loads(source, object_pairs_hook=unique_members)
        if (not isinstance(parsed, dict) or parsed.get('lockfileVersion') != 3
                or not isinstance(parsed.get('packages'), dict)):
            return None
        if any(not isinstance(entry, dict) or entry.get('link')
               or str(entry.get('resolved', '')).startswith(('file:', '../', './'))
               for entry in parsed['packages'].values()):
            return None
        records = []
        start = len(source) - len(source.lstrip())
        records.append((0, start + 1, 'metadata'))
        for key, begin, value, end in object_members(source, start):
            if key != 'packages':
                records.append((begin, end, 'metadata'))
                continue
            records.append((begin, value + 1, 'metadata'))
            for package, entry_start, _, entry_end in object_members(source, value):
                records.append((entry_start, entry_end, 'package:' + package if package else 'metadata'))
            records.append((end - 1, end, 'metadata'))
        records.append((source.rfind('}'), len(source), 'metadata'))
        return records
    except (ValueError, IndexError, TypeError):
        return None
