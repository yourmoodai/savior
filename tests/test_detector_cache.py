"""Check detector integrity without external network or a model download."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
from detector import CATALOG, fetch_file, materialize
from detector_transfer import transfer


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
        with patch("detector.fetch_file", side_effect=transfer):
            materialize(self.directory, download=download, catalog=self.catalog)

    def test_verified_hit_is_offline(self):
        self.file.write_bytes(self.payload)
        with patch("detector_transfer.urlopen", side_effect=AssertionError("unexpected download")):
            self.run_cache(True)
            self.run_cache(False)

    def test_invalid_list_and_stale_partial_are_rejected(self):
        self.file.write_bytes(self.payload)
        self.file.with_suffix(".bin.partial").touch()
        with self.assertRaisesRegex(ValueError, "unexpected_model_files"):
            self.run_cache(True)
        data = json.loads(self.catalog.read_text())
        data["models"][0]["scope"]["allowed"] = "invalid"
        self.catalog.write_text(json.dumps(data))
        check = subprocess.run(["node", "--input-type=module", "-e",
            "import {validateModelCatalog} from './scripts/model-catalog.mjs';"
            "import {readFileSync} from 'node:fs';"
            "validateModelCatalog(JSON.parse(readFileSync(0,'utf8')))"],
            input=json.dumps(data), text=True, capture_output=True, cwd=CATALOG.parents[1])
        self.assertNotEqual(check.returncode, 0)
        self.assertIn("invalid_model_catalog", check.stderr)
        with self.assertRaisesRegex(ValueError, "invalid_model_catalog"):
            self.run_cache(True)

    def test_missing_and_corrupt_cache_repaired(self):
        for previous in (None, b"stale"):
            with self.subTest(previous=previous):
                if previous is not None:
                    self.file.write_bytes(previous)
                with patch("detector_transfer.urlopen", return_value=Response(self.payload)) as fetch:
                    self.run_cache(True)
                    fetch.assert_called_once()
                self.assertEqual(self.file.read_bytes(), self.payload)

    def test_private_creation_and_elapsed_download_deadline(self):
        partial = self.file.with_suffix(".partial")
        previous = os.umask(0)
        try:
            with patch("detector_transfer.urlopen", return_value=Response(self.payload)):
                transfer("https://example.com/model", partial)
        finally:
            os.umask(previous)
        if os.name == "posix":
            self.assertEqual(partial.stat().st_mode & 0o777, 0o600)
        finished = threading.Event()

        class SlowHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"start")
                self.wfile.flush()
                finished.wait(5)

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), SlowHandler) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                with patch("detector.DOWNLOAD_TIMEOUT", 0.5), self.assertRaises(subprocess.TimeoutExpired):
                    fetch_file(f"http://127.0.0.1:{server.server_port}/model", partial)
            finally:
                finished.set()
                server.shutdown()
                thread.join()

    def test_invalid_response_preserves_destination(self):
        self.file.write_bytes(b"original")
        with patch("detector_transfer.urlopen", return_value=Response(b"wrong")):
            with self.assertRaisesRegex(ValueError, "digest_mismatch"):
                self.run_cache(True)
        self.assertEqual(self.file.read_bytes(), b"original")

    def test_resume_checks_range(self):
        partial = self.file.with_suffix(".bin.partial")
        partial.write_bytes(self.payload[:3])
        with patch("detector_transfer.urlopen", return_value=Response(self.payload[3:], 206, "bytes 2-10/11")):
            with self.assertRaisesRegex(ValueError, "invalid_download_range"):
                self.run_cache(True)
        self.assertEqual(partial.read_bytes(), self.payload[:3])
        with patch("detector_transfer.urlopen", return_value=Response(self.payload[3:], 206, "bytes 3-14/15")) as fetch:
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
