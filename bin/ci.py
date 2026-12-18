"""Project-specific commands used by organization CI and contributor hooks."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


COMMIT_TOOL = "git+https://github.com/yourmoodai/.github.git@2a1c0b793c4256c3b436b344f70f4863d781e399#subdirectory=actions/check-commits"


def rerun_release(run_id, attempt):
    """Restart the complete producer chain only on explicit operator request."""
    if not all(re.fullmatch('[1-9][0-9]*', value) for value in (run_id, attempt)):
        raise SystemExit('invalid run or attempt')
    repo = 'yourmoodai/savior'
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    endpoint = f'repos/{repo}/actions/runs/{run_id}'
    run = json.loads(subprocess.check_output(['gh', 'api', endpoint], text=True))
    if (run['repository']['full_name'] != repo or run['head_repository']['full_name'] != repo
            or run['head_sha'] != revision or str(run['id']) != run_id or str(run['run_attempt']) != attempt
            or run['status'] != 'completed' or run['conclusion'] != 'failure'):
        raise SystemExit('expected the failed attempt for this checkout')
    path = run['path']
    if path in ('.github/workflows/qualification.yml', '.github/workflows/compatibility.yml'):
        if run['head_branch'] != 'main' or run['event'] not in ('push', 'schedule', 'workflow_dispatch'):
            raise SystemExit('expected a main workflow')
    elif path in ('.github/workflows/release.yml', '.github/workflows/development-release.yml'):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/release'))
        try:
            from version_gate import release_workflow
        finally:
            sys.path.pop(0)
        if run['event'] != 'push' or release_workflow(run['head_branch']) != path:
            raise SystemExit('expected a release tag')
    else:
        raise SystemExit('unsupported release workflow')
    # The full-run endpoint includes successful producers and all matrix legs.
    return subprocess.call(['gh', 'api', '--method', 'POST', endpoint + '/rerun'])


def main(args: list[str]) -> int:
    if len(args) == 4 and args[:2] == ['release', 'rerun-all']:
        return rerun_release(*args[2:])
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
    raise SystemExit("usage: python3 bin/ci.py commits [args] | release {gate,installed,installed-native} | "
                     "release rerun-all RUN_ID ATTEMPT | cache {fill,verify} detector DIR")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
