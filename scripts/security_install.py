"""Install a pinned scanner by copying only its verified archive member."""

import argparse
import hashlib
import json
from pathlib import Path
import platform
import tarfile
import tempfile
import urllib.request


ROOT = Path(__file__).resolve().parents[1]


def install(scanner='trivy'):
    lock = json.loads((ROOT / 'scripts/security-tools.lock.json').read_text())
    target = f'{platform.system()}-{platform.machine()}'
    spec = lock[scanner]['assets'].get(target)
    if spec is None:
        raise ValueError('unsupported scanner platform')
    destination = ROOT / '.cache/security/bin' / scanner
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temporary:
        archive = Path(temporary) / 'scanner.tar.gz'
        urllib.request.urlretrieve(spec['url'], archive)
        with archive.open('rb') as source:
            if hashlib.file_digest(source, 'sha256').hexdigest() != spec['sha256']:
                raise ValueError('scanner checksum mismatch')
        with tarfile.open(archive) as bundle:
            member = bundle.getmember(spec['member'])
            if not member.isfile():
                raise ValueError('invalid scanner binary')
            with bundle.extractfile(member) as source:
                destination.write_bytes(source.read())
    destination.chmod(0o755)
    print(destination.parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scanner', nargs='?', default='trivy', choices=('trivy', 'cargo-audit'))
    install(parser.parse_args().scanner)


if __name__ == '__main__':
    main()
