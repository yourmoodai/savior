"""Recognize descriptive manifest edits in an admitted PR merge tree."""
import json
import re
import subprocess
import sys
import tomllib


FIELDS = ('description', 'homepage')
JSON_FILES = {'package.json', '.claude-plugin/plugin.json'}
MANIFEST_LINE = re.compile(
    rb"""(?m)^[ \t]*(?:"(?:description|homepage)"[ \t]*:|(?:description|homepage)[ \t]*=)"""
    rb"""[ \t]*(?:"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*,?[ \t]*\r?$\n?""")


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate json key')
    return obj


def descriptive_fields(path, data):
    if path in JSON_FILES:
        parsed = json.loads(data.decode(), object_pairs_hook=unique_object)
        package = parsed
    else:
        parsed = tomllib.loads(data.decode())
        package = parsed['workspace']['package'] if path == 'Cargo.toml' else parsed['package']
    if not isinstance(package, dict):
        raise ValueError('expected package metadata table')
    fields = {key: package.pop(key) for key in FIELDS if isinstance(package.get(key), str)}
    return parsed, fields


def metadata_only(base, merge):
    if not all(re.fullmatch(r'[0-9a-f]{40}', sha) for sha in (base, merge)):
        return False
    try:
        changes = subprocess.check_output(['git', 'diff', '--raw', '-z', '--no-renames', '--no-abbrev',
                                           base, merge, '--']).split(b'\0')[:-1]
        for header, filename in zip(changes[::2], changes[1::2], strict=True):
            path = filename.decode()
            if path not in JSON_FILES and path != 'Cargo.toml' and not re.fullmatch(r'crates/[^/]+/Cargo\.toml', path):
                return False
            old_mode, new_mode, old, new, status = header.split()
            if (old_mode, new_mode, status) != (b':100644', b'100644', b'M'):
                return False
            if any(int(subprocess.check_output(['git', 'cat-file', '-s', oid])) > 262144 for oid in (old, new)):  # 256 KiB
                return False
            before, after = (subprocess.check_output(['git', 'cat-file', 'blob', oid]) for oid in (old, new))
            if MANIFEST_LINE.sub(b'', before) != MANIFEST_LINE.sub(b'', after):
                return False
            left, old_fields = descriptive_fields(path, before)
            right, new_fields = descriptive_fields(path, after)
            if left != right or old_fields == new_fields:
                return False
        return bool(changes)
    except (ValueError, KeyError, TypeError, RecursionError, OSError, subprocess.CalledProcessError):
        return False


if __name__ == '__main__':
    print('metadata_only=' + str(metadata_only(*sys.argv[1:])).lower())
