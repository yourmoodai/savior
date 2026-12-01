import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import package


class NativeContractTests(unittest.TestCase):
    def test_stage_rejects_an_unreviewed_api_before_preparing_artifacts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root/'native').mkdir()
            (root/'crates/node').mkdir(parents=True)
            (root/'crates/node/api-v1.d.ts').write_text('export declare function rewrite(): string\n')
            destination = root/'parts'
            with patch.object(package, 'ROOT', root):
                with self.assertRaises(FileNotFoundError):
                    package.stage('darwin-arm64', destination)
                (root/'native/index.d.ts').write_text('export declare function rewrite(): void\n')
                with self.assertRaisesRegex(ValueError, 'native_api_contract_mismatch'):
                    package.stage('darwin-arm64', destination)
            self.assertFalse(destination.exists())
