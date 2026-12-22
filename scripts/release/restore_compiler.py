"""Restore trusted compiler objects to an empty directory outside the checkout."""
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


def unpack(stream, root):
    remaining = 1024 ** 3  # 1 GiB
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for entry in archive:
            path = Path(entry.name)
            if not path.parts or path.parts[0] != '.compiler-cache' or '..' in path.parts:
                raise ValueError('invalid cache path')
            if entry.isdir():
                continue
            remaining -= entry.size
            if not entry.isfile() or remaining < 0 or entry.size < 0:
                raise ValueError('invalid compiler cache member')
            # Use the runner's settings even when the producer initialized a config.
            if path.name == 'ccache.conf':
                continue
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open('xb') as output:
                shutil.copyfileobj(archive.extractfile(entry), output)


def main():
    root = Path(os.environ['RUNNER_TEMP'])
    url = os.environ.pop('CACHE_DOWNLOAD', '')
    if not url:
        print('compiler cache miss')
        return
    with tempfile.TemporaryDirectory(dir=root) as temp:
        data = Path(temp) / 'objects.zst'
        try:
            subprocess.run(['curl', '-q', '-fs', '--proto', '=https', '--max-time', '90',
                            '--max-filesize', '536870912', '-o', data, '--config', '-'],
                           input='url = "' + url + '"\\n', text=True, check=True)
            with subprocess.Popen(['zstd', '-dc', data], stdout=subprocess.PIPE) as proc:
                try:
                    unpack(proc.stdout, Path(temp))
                    while proc.stdout.read(65536):
                        pass
                finally:
                    proc.stdout.close()
            if proc.returncode:
                raise ValueError('invalid compressed data')
            (Path(temp) / '.compiler-cache').rename(root / 'compiler-cache')
            print('compiler cache restored', data.stat().st_size, 'bytes')
        except (OSError, ValueError, tarfile.TarError, subprocess.SubprocessError):
            print('compiler cache unavailable, using cold build')


if __name__ == '__main__':
    main()
