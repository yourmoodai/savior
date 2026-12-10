"""Project-specific commands used by organization CI and contributor hooks."""

from pathlib import Path
import subprocess
import sys


COMMIT_TOOL = "git+https://github.com/yourmoodai/.github.git@a450624ba690c3f51252626661c8438a396bc4e8#subdirectory=actions/check-commits"


def main(args: list[str]) -> int:
    if args[:1] == ["commits"]:
        return subprocess.call(["uvx", "--from", COMMIT_TOOL, "yourmood-commit", *args[1:]])
    if args == ["release", "gate"]:
        release = Path(__file__).resolve().parents[1] / "scripts/release/version_gate.py"
        return subprocess.call([sys.executable, str(release), "--tag"])
    raise SystemExit("usage: python3 bin/ci.py commits [args] | release gate")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
