"""Record composite-action timings without storing command arguments or output."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def record(mode, stage, command, output):
    if mode not in ('begin', 'end', 'run'):
        raise ValueError('invalid measurement mode')
    if not re.fullmatch(r'[a-z][a-z_]{0,63}', stage):
        raise ValueError('invalid stage name')
    if mode != 'run' and command or mode == 'run' and not command:
        raise ValueError('invalid stage command')
    output.parent.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()

    def append(row):
        with output.open('a', encoding='utf-8') as stream:
            stream.write(json.dumps({'stage': stage, **row}) + '\n')

    if mode == 'begin':
        append({'started': started})
        return 0
    if mode == 'end':
        events = [json.loads(line) for line in output.read_text().splitlines()]
        started = next(row['started'] for row in reversed(events) if row['stage'] == stage and 'started' in row)
        append({'seconds': time.perf_counter() - started})
        return 0
    code = 127
    try:
        if sys.platform == 'win32' and command[0] == 'npm':
            command = ['npm.cmd', *command[1:]]
        code = subprocess.run(command, check=False).returncode
        if code < 0:
            code = 128 - code
        return code
    finally:
        append({'seconds': time.perf_counter() - started, 'exit_code': code})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['begin', 'end', 'run'])
    parser.add_argument('stage')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    output = Path(os.environ.get('RUNNER_TEMP', '.cache')) / 'savior-stage-times.jsonl'
    raise SystemExit(record(args.mode, args.stage, args.command, output))


if __name__ == '__main__':
    main()
