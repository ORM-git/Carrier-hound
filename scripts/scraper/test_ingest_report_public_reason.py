"""Row 358: why a run failed has to be readable without a token, so it has to be in an annotation."""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from scripts.scraper import ingest_report


def cohort(report, exit_code="1", stderr=None):
    """The `cohort` command as the workflow runs it. Returns its annotations and the folder it wrote to."""
    folder = Path(tempfile.mkdtemp())
    path = folder / "python-ingest-workday.json"
    if report is not None:
        path.write_text(json.dumps(report), encoding="utf-8")
    if stderr is not None:
        (folder / "python-ingest-workday-stderr.log").write_text(stderr, encoding="utf-8")
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        ingest_report.main(["cohort", "--cohort", "workday", "--exit-code", exit_code, "--report", str(path),
                            "--out", str(folder / "python-ingest-summary-workday.json")])
    return [line for line in out.getvalue().splitlines() if line.startswith("::")], folder


def aggregate(folder):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = ingest_report.main(["aggregate", "--dir", str(folder), "--expect", "workday"])
    return code, [line for line in out.getvalue().splitlines() if line.startswith("::")]


class PublicReason(unittest.TestCase):
    def test_a_run_that_left_no_report_says_what_the_runner_said(self):
        lines, folder = cohort(None, stderr="Traceback\n  File x\nRuntimeError: auth refused 100%\n")
        self.assertIn("auth refused 100%25", lines[0])
        self.assertTrue(lines[0].startswith("::error title=Ingestion failed [workday] exit 1::"))
        code, overall = aggregate(folder)
        self.assertEqual(code, 1)
        self.assertIn("auth refused", overall[0])

    def test_a_guard_with_no_failed_source_is_named(self):
        lines, _ = cohort({"dry_run": False, "guard_block_reason": "persistence_failed: HTTP 500", "db": {"persistence_failed": True}})
        self.assertIn("guard: persistence_failed: HTTP 500", lines[0])

    def test_the_whole_reason_comes_before_the_ten_errors_that_github_keeps(self):
        failed = [{"source": f"workday:{i}", "error": "HTTP 500"} for i in range(14)]
        lines, _ = cohort({"dry_run": False, "failed_sources": failed})
        self.assertIn("14 source(s) failed", lines[0])
        self.assertIn("and 9 more", lines[0])

    def test_a_green_run_and_a_deferral_raise_no_error(self):
        green, folder = cohort({"dry_run": False}, exit_code="0")
        self.assertEqual(green, [])
        self.assertEqual(aggregate(folder), (0, []))
        deferred, folder = cohort({"dry_run": False, "guard_block_reason": "noop_deferred: all"}, exit_code="3")
        self.assertFalse(any(line.startswith("::error") for line in deferred))
        self.assertEqual(aggregate(folder), (0, []))


if __name__ == "__main__":
    unittest.main()
