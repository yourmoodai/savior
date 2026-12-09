import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from manifest_metadata import metadata_only


class ManifestMetadataTests(unittest.TestCase):
    def test_complete_git_changes_determine_which_prs_skip_builds(self):
        original = subprocess.check_output
        with tempfile.TemporaryDirectory() as directory:
            def git(*args):
                return original(['git', *args], cwd=directory).decode().strip()

            git('init', '-q')
            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.org')
            git('config', 'commit.gpgsign', 'false')
            files = {'package.json': '{\n  "description": "old",\n  "scripts": {"build": "old"}\n}\n',
                     '.claude-plugin/plugin.json': '{\n  "homepage": "old"\n}\n',
                     'Cargo.toml': '[workspace.package]\nhomepage = "old"\n',
                     'crates/network/Cargo.toml': '[package]\ndescription = "old"\n[dependencies]\nlib = "old"\n'}
            def commit(contents):
                for name, text in contents.items():
                    path = Path(directory, name)
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(text)
                git('add', '.')
                git('commit', '-qm', 'fixture')
                return git('rev-parse', 'HEAD')

            base = commit(files)
            updated = {p: text.replace('"old"', '"new"', 1) for p, text in files.items()}
            head = commit(updated)
            with patch('manifest_metadata.subprocess.check_output', side_effect=lambda cmd: original(cmd, cwd=directory)):
                self.assertTrue(metadata_only(base, head))
                self.assertFalse(metadata_only(base, base))
            for path, content in (
                ('package.json', updated['package.json'].replace('"build": "old"', '"build": "new"')),
                ('package.json', '{\n  "description": "ignored",\n  "description": "new"\n}\n'),
                ('crates/network/Cargo.toml', updated['crates/network/Cargo.toml'].replace('lib = "old"', 'lib = "new"')),
                ('Cargo.toml', '[dependencies]\ndescription = "new"\n'),
                ('Cargo.toml', '[invalid'),
                ('src/lib.rs', '// runtime change\n'),
            ):
                with self.subTest(path=path, content=content):
                    revision = commit({**updated, path: content})
                    with patch('manifest_metadata.subprocess.check_output', side_effect=lambda cmd: original(cmd, cwd=directory)):
                        self.assertFalse(metadata_only(base, revision))
