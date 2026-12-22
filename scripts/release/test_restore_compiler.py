import io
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
                           ('.compiler-cache/ccache.conf', tarfile.REGTYPE),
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
