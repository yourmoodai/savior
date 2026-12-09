"""Exercise the screen's exit status and published timing evidence."""
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch


class PromptEditorScreenTests(unittest.TestCase):
    def test_only_complete_successful_timing_cohorts_receive_a_percentile(self):
        main = runpy.run_path("scripts/screen-prompt-editors.py")["main"]

        def run(mode, scenario, repeats, directory):
            if scenario == "holdout":
                rows = [{"id": "protected", "error": "protected_span_detected"}]
            else:
                rows = [{"id": scenario, "elapsed_ms": n+1} for n in range(repeats)]
                if scenario == "window":
                    rows[0]["error"] = "ambiguous_window"
                if scenario == "ceiling":
                    rows.pop()
            return {"mode": mode, "scenario": scenario, "rows": rows}

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "report.json"
            fixture = root / "fixtures.jsonl"
            fixture.write_text(json.dumps(dict(id="protected", text="`damn`", words=["damn"], aside="",
                                               refuse=True, reviewed=False, split="holdout")))
            (root / "manifest.json").write_text("{}")
            with patch.dict(main.__globals__, FIXTURES=fixture, RUNNER=fixture, MODES=["shared"], run=run), \
                    patch.object(sys, "argv", ["screen", directory, str(output)]):
                with self.assertRaisesRegex(SystemExit, "incomplete_screen"):
                    main()
            report = json.loads(output.read_text())
            self.assertEqual(report["holdout"][0]["scores"]["expected_refused"], 1)
            for result in report["timings"]:
                if result["scenario"] == "short":
                    self.assertEqual(result["empirical_p99_ms"], len(result["rows"]))
                else:
                    self.assertIn("error", result)
                    self.assertNotIn("empirical_p99_ms", result)
