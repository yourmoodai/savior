"""Read the trusted loader contract for a local App review without executing candidate code."""
import json
import sys

from native_loader import local_handoff
from source_graph import git_snapshots


def packet_for(base, head):
    sources = git_snapshots(base, head)
    packet = local_handoff(sources)
    if packet and (sources['old'].revision != base or sources['new'].revision != head):
        raise ValueError('native review revision changed')
    return packet


if __name__ == '__main__':
    print(json.dumps(packet_for(*sys.argv[1:]), separators=(',', ':')))
