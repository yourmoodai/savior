"""Check detector integrity without external network or a model download."""

import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
from detector import CATALOG, materialize


class Response(BytesIO):
    def __init__(self, payload: bytes, status: int = 200, content_range: str = ""):
        super().__init__(payload)
        self.status = status
        self.headers = {"content-range": content_range}


class DetectorCacheTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.directory = root / "input"
        self.directory.mkdir()
        self.file = self.directory / "model.bin"
        self.catalog = root / "catalog.json"
        model = json.loads(CATALOG.read_text())
        self.payload = b"pinned detector"
        detector = next(m for m in model["models"] if "delivery_detector" in m["roles"])
        detector["artifacts"] = [{"file": self.file.name, "sha256": hashlib.sha256(self.payload).hexdigest()}]
        self.catalog.write_text(json.dumps(model))

    def run_cache(self, download: bool):
        materialize(self.directory, download=download, catalog=self.catalog)

    def test_verified_hit_is_offline(self):
        self.file.write_bytes(self.payload)
        with patch("detector.urlopen", side_effect=AssertionError("unexpected download")):
            self.run_cache(True)
            self.run_cache(False)

    def test_missing_and_corrupt_cache_repaired(self):
        for previous in (None, b"stale"):
            with self.subTest(previous=previous):
                if previous is not None:
                    self.file.write_bytes(previous)
                with patch("detector.urlopen", return_value=Response(self.payload)) as fetch:
                    self.run_cache(True)
                    fetch.assert_called_once()
                self.assertEqual(self.file.read_bytes(), self.payload)

    def test_invalid_response_preserves_destination(self):
        self.file.write_bytes(b"original")
        with patch("detector.urlopen", return_value=Response(b"wrong")):
            with self.assertRaisesRegex(ValueError, "digest_mismatch"):
                self.run_cache(True)
        self.assertEqual(self.file.read_bytes(), b"original")

    def test_resume_checks_range(self):
        partial = self.file.with_suffix(".bin.partial")
        partial.write_bytes(self.payload[:3])
        with patch("detector.urlopen", return_value=Response(self.payload[3:], 206, "bytes 2-10/11")):
            with self.assertRaisesRegex(ValueError, "invalid_download_range"):
                self.run_cache(True)
        self.assertEqual(partial.read_bytes(), self.payload[:3])
        with patch("detector.urlopen", return_value=Response(self.payload[3:], 206, "bytes 3-14/15")) as fetch:
            self.run_cache(True)
            self.assertEqual(fetch.call_args.args[0].get_header("Range"), "bytes=3-")
        self.assertEqual(self.file.read_bytes(), self.payload)

    def test_verify_rejects_extra_or_modified_files(self):
        self.file.write_bytes(b"unverified")
        with self.assertRaisesRegex(ValueError, "digest_mismatch"):
            self.run_cache(False)
        self.file.write_bytes(self.payload)
        (self.directory / "extra").touch()
        with self.assertRaisesRegex(ValueError, "unexpected_model_files"):
            self.run_cache(False)


if __name__ == "__main__":
    unittest.main()
