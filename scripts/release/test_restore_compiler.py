import io
import os
import shutil
import subprocess
from pathlib import Path
import tarfile
import tempfile
import unittest

from restore_compiler import unpack


class RestoreTests(unittest.TestCase):
    def test_only_regular_cache_files(self):
        for name, kind in [('.compiler-cache/3/file', tarfile.REGTYPE),
                           ('../file', tarfile.REGTYPE), ('/file', tarfile.REGTYPE),
                           ('.compiler-cache/../file', tarfile.REGTYPE),
                           ('.compiler-cache/ccache.conf', tarfile.SYMTYPE),
                           ('.compiler-cache/link', tarfile.SYMTYPE)]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                stream = io.BytesIO()
                with tarfile.open(mode='w', fileobj=stream) as archive:
                    entry = tarfile.TarInfo(name)
                    entry.type = kind
                    archive.addfile(entry)
                stream.seek(0)
                if name == '.compiler-cache/3/file':
                    unpack(stream, Path(directory))
                    self.assertTrue((Path(directory) / name).is_file())
                else:
                    with self.assertRaises(ValueError):
                        unpack(stream, Path(directory))

    def test_configuration_does_not_discard_objects(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stream = io.BytesIO()
            with tarfile.open(mode='w', fileobj=stream) as archive:
                for name in ['ccache.conf', 'a/b/object']:
                    entry = tarfile.TarInfo('.compiler-cache/' + name)
                    entry.size = 3
                    archive.addfile(entry, io.BytesIO(b'abc'))
            stream.seek(0)
            unpack(stream, root)
            self.assertFalse((root / '.compiler-cache/ccache.conf').exists())
            self.assertEqual((root / '.compiler-cache/a/b/object').read_bytes(), b'abc')

    @unittest.skipUnless(shutil.which('ccache') and shutil.which('cc'), 'requires ccache and cc')
    def test_initialized_cache_hits_after_restore(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cache = root / '.compiler-cache'
            (root / 'probe.c').write_text('int probe(void) {return 42;}\n')

            def run(location, *args):
                env = dict(os.environ, CCACHE_DIR=str(location), CCACHE_COMPILERCHECK='content')
                return subprocess.check_output(['ccache', *args], env=env, cwd=root, text=True)

            run(cache, 'cc', '-c', 'probe.c')
            (cache / 'ccache.conf').touch()
            stream = io.BytesIO()
            with tarfile.open(mode='w', fileobj=stream) as archive:
                archive.add(cache, arcname=cache.name)
            stream.seek(0)
            unpack(stream, root / 'reader')
            restored = root / 'reader' / cache.name
            self.assertFalse((restored / 'ccache.conf').exists())
            run(restored, '--zero-stats')
            run(restored, 'cc', '-c', 'probe.c')
            stats = dict(line.split() for line in run(restored, '--print-stats').splitlines())
            self.assertEqual(int(stats['direct_cache_hit']) + int(stats['preprocessed_cache_hit']), 1)
