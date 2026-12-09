"""Compare the offline Rust prompt editor candidates using synthetic fixtures."""
import argparse
import hashlib
import json
import math
import os
import platform
import subprocess
import time
from pathlib import Path

FIXTURES = Path("tests/fixtures/prompt-editing.jsonl")
RUNNER = Path("target/release/prompt_editor")
MODES = ["baseline", "separate", "parallel", "shared"]


def byte_range(text, fragment):
    if text.count(fragment) != 1:
        raise ValueError("ambiguous_annotation")
    start = len(text[:text.index(fragment)].encode())
    return start, start + len(fragment.encode())


def score(fixtures, rows):
    counts = dict(exact=0, valid_refused=0, expected_refusal=0, expected_refused=0,
                  valid_forwarded=0, edited_task_bytes=0, residual_aside=0,
                  word_tp=0, word_fp=0, word_fn=0)
    if [r["id"] for r in rows] != [r["id"] for r in fixtures]:
        raise ValueError("incomplete_holdout")
    for fixture, row in zip(fixtures, rows):
        text = fixture["text"]
        expected = text
        words = {byte_range(text, word) for word in fixture["words"]}
        allowed = set()
        aside = set()
        if fixture["aside"]:
            a, b = byte_range(text, fixture["aside"])
            aside = set(range(a, b))
            allowed.update(aside)
            expected = text.replace(fixture["aside"], "")
            if fixture["capitalize"]:
                allowed.add(b)
                expected = expected[0].upper() + expected[1:]
        for word in fixture["words"]:
            expected = expected.replace(word, "@#$%!")
        for a, b in words:
            allowed.update(range(a, b))
        proposals = row.get("proposals", [])
        selected = {(p["start"], p["end"]) for p in proposals if p.get("kind", "MaskWord") == "MaskWord"}
        counts["word_tp"] += len(words & selected)
        counts["word_fp"] += len(selected - words)
        counts["word_fn"] += len(words - selected)
        refused = "error" in row
        if fixture["refuse"]:
            counts["expected_refusal"] += 1
            allowed_errors = ({"protected_span_detected"} if fixture["words"]
                              else {"invalid_input", "ambiguous_prediction", "ambiguous_word"})
            valid_refusal = row.get("error") in allowed_errors
            counts["expected_refused"] += valid_refusal
            correct = valid_refusal
        else:
            counts["valid_refused"] += refused
            correct = row.get("output") == expected
            if not refused:
                counts["valid_forwarded"] += 1
                edited = {i for p in proposals for i in range(p["start"], p["end"])}
                counts["edited_task_bytes"] += len(edited - allowed)
                counts["residual_aside"] += bool(aside - edited)
        row["expected_output"] = None if fixture["refuse"] else expected
        row["expected_refusal"] = fixture["refuse"]
        row["matches_fixture"] = correct
        counts["exact"] += correct
    tp = counts["word_tp"]
    for metric, errors in [("precision", "word_fp"), ("recall", "word_fn")]:
        denominator = tp + counts[errors]
        counts["word_" + metric] = tp / denominator if denominator else None
    return counts


def run(mode, scenario, repeats, directory):
    started = time.monotonic_ns()
    try:
        child = subprocess.run([RUNNER, mode, directory, scenario, str(repeats)],
                               capture_output=True, text=True, timeout=120)
    except subprocess.TimeoutExpired:
        return {"mode": mode, "scenario": scenario, "error": "worker_timeout",
                "process_ms": (time.monotonic_ns()-started)/1e6}
    elapsed = (time.monotonic_ns()-started)/1e6
    if child.returncode:
        return {"mode": mode, "scenario": scenario, "error": "worker_failed",
                "exit_code": child.returncode, "process_ms": elapsed}
    try:
        result = json.loads(child.stdout)
    except json.JSONDecodeError:
        return {"mode": mode, "scenario": scenario, "error": "invalid_result", "process_ms": elapsed}
    result["process_ms"] = elapsed
    return result


def record_timing(result, scenario, repeats):
    if "error" in result:
        return
    rows = result.get("rows")
    if not isinstance(rows, list) or len(rows) != repeats:
        result["error"] = "incomplete_timing"
        return
    times = []
    for row in rows:
        if not isinstance(row, dict) or row.get("id") != scenario or "error" in row:
            result["error"] = "invalid_timing_attempt"
            return
        elapsed = row.get("elapsed_ms")
        if type(elapsed) not in (float, int) or not math.isfinite(elapsed) or elapsed < 0:
            result["error"] = "invalid_elapsed_time"
            return
        times.append(elapsed)
    result["empirical_p99_ms"] = sorted(times)[math.ceil(.99 * repeats)-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    fixtures = [json.loads(line) for line in FIXTURES.read_text().splitlines()]
    holdout = [f for f in fixtures if f["split"] == "holdout"]
    if options.output.exists():
        raise ValueError("output_exists")
    report = {"qualified": False, "fixture_count": len(holdout), "reviewed": all(f["reviewed"] for f in holdout),
              "hardware": platform.machine(), "os": platform.platform(), "load_average_start": os.getloadavg(),
              "source": subprocess.check_output(["git","rev-parse","HEAD"], text=True).strip(),
              "runner_sha256": hashlib.sha256(RUNNER.read_bytes()).hexdigest(),
              "threads": {k: os.getenv(k, "default") for k in ["RAYON_NUM_THREADS", "CANDLE_NUM_THREADS"]},
              "manifest": json.loads((options.directory/"manifest.json").read_text()),
              "boundary": "Rust lab process; resident timings exclude load; process_ms includes exit",
              "holdout": [], "timings": []}
    for mode in MODES:
        result = run(mode, "holdout", 1, options.directory)
        report["holdout"].append(result)
        if "rows" in result:
            result["scores"] = score(holdout, result["rows"])
        elif "error" not in result:
            result["error"] = "incomplete_holdout"
        for scenario, repeats, processes in [("short", 10, 1), ("short", 1, 5), ("window", 3, 1), ("ceiling", 1, 1)]:
            for _ in range(processes):
                result = run(mode, scenario, repeats, options.directory)
                record_timing(result, scenario, repeats)
                report["timings"].append(result)
    with options.output.open("x") as out:
        json.dump(report, out, indent=2, ensure_ascii=False)
        out.write("\n")
    if any("error" in r for r in report["holdout"] + report["timings"]):
        raise SystemExit("incomplete_screen")


if __name__ == "__main__":
    main()
