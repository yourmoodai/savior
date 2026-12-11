"""Project-specific commands used by organization CI and contributor hooks."""

import json
import os
from pathlib import Path
import subprocess
import sys


COMMIT_TOOL = "git+https://github.com/yourmoodai/.github.git@a450624ba690c3f51252626661c8438a396bc4e8#subdirectory=actions/check-commits"


def main(args: list[str]) -> int:
    if len(args) == 4 and args[0] == "cache" and args[1] in ("fill", "verify") and args[2] == "detector":
        from detector import materialize
        materialize(Path(args[3]), download=args[1] == "fill", catalog=Path("models/catalog.json"))
        return 0
    if args[:1] == ["commits"]:
        checker = ["uvx", "--from", COMMIT_TOOL, "yourmood-commit"]
        if args[1:] == ["--latest"]:
            message = subprocess.check_output(["git", "log", "-1", "--format=%B", "HEAD"])
            return subprocess.run(checker, input=message).returncode
        return subprocess.call([*checker, *args[1:]])
    if args == ["release", "gate"]:
        release = Path("scripts/release/version_gate.py")
        return subprocess.call([sys.executable, str(release), "--tag"])
    if args in (["release", "installed"], ["release", "installed-native"]):
        command = [sys.executable, "scripts/release/smoke.py", ".cache/release"]
        environment = os.environ.copy()
        if args[1] == "installed-native":
            config, public_key = json.loads(environment["CI_RELEASE_CONFIGURATION"])
            if not all(isinstance(value, str) and value for value in (config, public_key)):
                raise ValueError("signed release settings missing")
            environment.update(SAVIOR_RELEASE_CONFIG=config, SAVIOR_RELEASE_PUBLIC_KEY=public_key)
            command.append("--native")
        return subprocess.call(command, env=environment)
    raise SystemExit("usage: python3 bin/ci.py commits [args] | release {gate,installed,installed-native} | cache {fill,verify} detector DIR")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
