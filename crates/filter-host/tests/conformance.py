"""Run against a staged CLI and companion, using only disposable synthetic libraries."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

fixture = Path(__file__).resolve().parents[1] / "fixtures/example.rs"
suffix = {"darwin": ".dylib", "linux": ".so", "win32": ".dll"}[sys.platform]


def exercise(cli, path, text, expected, mode="development", digest=None, capability="spans"):
    args = [cli, "filter", mode, str(path)]
    if mode == "staging":
        args.append(digest or hashlib.sha256(path.read_bytes()).hexdigest())
    if capability == "mask-word":
        args.append(capability)
    result = subprocess.run(args, text=True, encoding="utf8", capture_output=True,
                            input=json.dumps(dict(version=1, text=text)), timeout=12)
    data = json.loads(result.stdout)
    assert data["status"] == expected and (result.returncode == 0) == (expected != "error")
    assert text not in result.stderr
    if expected == "error":
        assert "text" not in data
    elif expected == "unchanged":
        assert data["text"] == text
    else:
        assert data["replacement_count"] == 1 and "sample" not in data["text"]
        assert data["text"].startswith("Keep ") and data["text"].endswith(" intact.")
    return data


def check(cli):
    with tempfile.TemporaryDirectory() as tmp:
        def build(flag):
            lib = Path(tmp).resolve() / (flag + suffix)
            subprocess.run(["rustc", "--edition=2024", "--crate-type=cdylib",
                            "--cfg", flag, fixture, "-o", lib], check=True)
            return lib
        alone = Path(shutil.copy2(cli, tmp))
        missing = exercise(alone, Path(tmp) / ("missing"+suffix), "sample", "error")
        assert missing["code"] == "filter_host_unavailable"
        good = build("faults")
        mask = build("mask_word")
        exercise(cli, mask, "sample", "error")
        exercise(cli, good, "sample", "error", capability="mask-word")
        result = exercise(cli, mask, "Keep sample intact.", "rewritten", "staging", capability="mask-word")
        assert result["text"] == "Keep @#$%! intact."
        exercise(cli, good, "Keep sample intact.", "rewritten")
        exercise(cli, good, "unchanged text", "unchanged", "staging")
        exercise(cli, good, "sample", "error", "staging", "0"*64)
        exercise(cli, build("wrong_version"), "sample", "error")
        exercise(cli, Path(tmp) / ("missing"+suffix), "sample", "error")
        for text in ["exit", "overflow", "invalid", "é sample", "`sample`", "x"*65537]:
            exercise(cli, good, text, "error")
        assert exercise(cli, good, "hang", "error")["code"] == "processing_timeout"


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve())
