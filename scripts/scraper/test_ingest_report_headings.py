"""Failure headings in the cohort summary must match the guard that actually ran (reporting only, offline)."""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from scripts.scraper import ingest_report

WHOLE_COHORT = "this cohort's writes and expiry withheld"


def workday_report(guard: str, failed: list[str], persisted: dict, deferred: list[str] | None = None) -> dict:
    return {
        "dry_run": False,
        "selected_sources": ["workday:a", "workday:b", "workday:deloitte"],
        "completed_sources": [s for s in ("workday:a", "workday:b") if s not in failed + (deferred or [])],
        "failed_sources": [{"source": s, "source_type": "workday", "error": "HTTP 429 Too Many Requests"} for s in failed],
        "deferred_sources": [{"source": s, "reason": "cooldown", "next_eligible_at": None} for s in deferred or []],
        "persisted_counts": persisted,
        "db": {"persistence_failed": False, "failed_writes": 0, "expired": 0},
        "guard_block_reason": guard,
    }


def render(report: dict, exit_code: str, cohort: str = "workday") -> str:
    return ingest_report.render_cohort(ingest_report.cohort_summary(report, exit_code, cohort))


# Shape of run 45810986130: completed Workday boards saved (12 inserted, 28 updated); Deloitte hit a 429.
ISOLATED = workday_report(
    "workday_isolated: 1 failed Workday board(s) wrote nothing; completed boards were written; Workday never expires",
    failed=["workday:deloitte"],
    persisted={"inserted": 12, "updated": 28, "unchanged": 3},
)
WITHHELD = {
    **workday_report(
        "write_withheld: 1 failed source(s) in this run; no inserts, updates, company sync or expiry",
        failed=[],
        persisted={"inserted": 0, "updated": 0, "unchanged": 0},
    ),
    "failed_sources": [{"source": "greenhouse:acme", "source_type": "greenhouse", "error": "HTTP 500"}],
}
ALL_WORKDAY_FAILED = workday_report(
    "write_withheld: all 3 attempted Workday board(s) failed; nothing written",
    failed=["workday:a", "workday:b", "workday:deloitte"],
    persisted={"inserted": 0, "updated": 0, "unchanged": 0},
)
NOOP = workday_report(
    "noop_deferred: no Workday board was fetched and persisted this run (3 deferred); not a successful write",
    failed=[],
    persisted={"inserted": 0, "updated": 0, "unchanged": 0},
    deferred=["workday:a", "workday:b", "workday:deloitte"],
)


class FailureHeadingTests(unittest.TestCase):
    def test_isolated_board_failure_says_only_failed_boards_saved_nothing(self):
        text = render(ISOLATED, "1")
        self.assertIn("Failed Workday boards (isolated): these boards saved nothing", text)
        self.assertIn("completed boards may have saved", text)
        self.assertIn("Workday never expires jobs", text)
        self.assertIn("`workday:deloitte`: HTTP 429", text)
        self.assertIn("| confirmed inserted | 12 |", text)
        self.assertIn("| confirmed updated | 28 |", text)

    def test_isolated_negative_control_never_claims_the_whole_cohort_was_withheld(self):
        text = render(ISOLATED, "1")
        self.assertNotIn(WHOLE_COHORT, text)
        self.assertNotIn("nothing written", text.lower().split("| guard |")[0])

    def test_whole_cohort_wording_only_when_that_guard_withheld_everything(self):
        for name, report in (("blocking non-Workday failure", WITHHELD), ("every Workday board failed", ALL_WORKDAY_FAILED)):
            with self.subTest(name):
                text = render(report, "1")
                self.assertIn(WHOLE_COHORT, text)
                self.assertNotIn("completed boards may have saved", text)

    def test_all_deferred_noop_is_never_presented_as_a_successful_completed_run(self):
        text = render(NOOP, "3")
        self.assertIn("DEFERRED_NOOP (exit 3)", text)
        self.assertIn("No-op: every selected Workday board was deferred; nothing was written. Not a successful run.", text)
        self.assertNotIn(WHOLE_COHORT, text)
        self.assertNotIn(": OK (", text)

    def test_noop_negative_control_holds_even_if_the_exit_code_were_zero(self):
        # The heading follows the guard, so a mislabelled exit code cannot make a no-op read as success.
        text = render(NOOP, "0")
        self.assertIn("Not a successful run.", text)

    def test_noop_deferred_with_exit_zero_is_not_ok_in_summary_heading_annotation_and_aggregate(self):
        summary = ingest_report.cohort_summary(NOOP, "0", "workday")
        self.assertEqual(summary["status"], "deferred_noop")
        self.assertEqual(summary["exit_code"], "0")
        text = ingest_report.render_cohort(summary)
        self.assertIn("DEFERRED_NOOP (exit 0)", text)
        self.assertNotIn(": OK (", text)
        self.assertTrue(any("Ingestion no-op [workday]" in a for a in ingest_report.annotations(summary)))
        overall, table = ingest_report.aggregate([summary], ["workday"])
        self.assertNotEqual(overall, "ok")
        self.assertIn("| workday | deferred_noop |", table)
        overall, _ = ingest_report.aggregate(
            [summary, ingest_report.cohort_summary(None, "0", "non-workday")], ["workday", "non-workday"])
        self.assertEqual(overall, "failed")

    def test_a_deferral_only_run_is_not_a_failed_workflow(self):
        # Checklist row 555, python-ingest run 245. The workday cohort selected 74 boards, attempted the four that were
        # out of cooldown, got HTTP 429 on all four with no Retry-After, deferred the other 70 and wrote nothing - by
        # design - and its guard exited 3. The record layer already said `warning`; only the workflow said "failed",
        # the same red as a crash.
        workday = ingest_report.cohort_summary(NOOP, "3", "workday")
        clean = ingest_report.cohort_summary(
            workday_report("", failed=[], persisted={"inserted": 12, "updated": 28, "unchanged": 0}), "0", "non-workday")
        overall, table = ingest_report.aggregate([workday, clean], ["workday", "non-workday"])
        self.assertEqual(overall, "deferred")
        # Distinct from ok on purpose: nothing may read this as a completed run that wrote something.
        self.assertNotEqual(overall, "ok")
        self.assertIn("| workday | deferred_noop |", table)
        self.assertIn("Deferred no-op: workday", table)
        self.assertIn("Nothing failed and nothing was written.", table)

    def test_a_deferral_does_not_mask_a_real_failure(self):
        # The other half of the contract: a cohort that attempted boards and failed keeps the run red, whether or not
        # another cohort deferred.
        deferred = ingest_report.cohort_summary(NOOP, "3", "workday")
        failed_non_workday = ingest_report.cohort_summary(ISOLATED, "1", "non-workday")
        self.assertEqual(ingest_report.aggregate([deferred, failed_non_workday], ["workday", "non-workday"])[0], "failed")
        ok_non_workday = ingest_report.cohort_summary(
            workday_report("", failed=[], persisted={"inserted": 1, "updated": 0, "unchanged": 0}), "0", "non-workday")
        # a deferral beside a clean cohort is the green case ...
        self.assertEqual(ingest_report.aggregate([deferred, ok_non_workday], ["workday", "non-workday"])[0], "deferred")
        # ... and a real failure beside a clean cohort is still red, deferral or not
        failed_workday = ingest_report.cohort_summary(ISOLATED, "1", "workday")
        self.assertEqual(ingest_report.aggregate([ok_non_workday, failed_workday], ["non-workday", "workday"])[0], "degraded")

    def test_the_aggregate_exit_code_separates_a_deferral_from_a_failure(self):
        with tempfile.TemporaryDirectory() as d:
            deferral = ingest_report.cohort_summary(NOOP, "3", "workday")
            clean = ingest_report.cohort_summary(
                workday_report("", failed=[], persisted={"inserted": 1, "updated": 0, "unchanged": 0}), "0", "non-workday")
            for summary in (deferral, clean):
                Path(d, f"python-ingest-summary-{summary['cohort']}.json").write_text(json.dumps(summary), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(ingest_report.main(["aggregate", "--dir", d, "--expect", "workday,non-workday"]), 0)
                # and the same directory still fails when a cohort genuinely fails
                broken = ingest_report.cohort_summary(ISOLATED, "1", "workday")
                Path(d, "python-ingest-summary-workday.json").write_text(json.dumps(broken), encoding="utf-8")
                self.assertEqual(ingest_report.main(["aggregate", "--dir", d, "--expect", "workday,non-workday"]), 1)

    def test_the_workflow_renders_the_guard_exit_three_as_a_deferral(self):
        # The guard keeps its exit 3 and its message; what changes is the status the workflow renders it as. Until the
        # workflow half lands this cell is red on purpose - the aggregate alone cannot make the run green while the
        # step that calls the cohort still exits 3.
        workflow = Path(".github/workflows/python-ingest.yml").read_text(encoding="utf-8")
        self.assertIn("code=$?", workflow)
        marker = 'if [ "$code" -eq 3 ]'
        self.assertIn(marker, workflow)
        # Assert on the branch itself, not on the file. `exit 0` appears elsewhere in a 300-line workflow, so a
        # whole-file check would pass with the branch deleted; and a branch that printed the notice and then fell
        # through to `exit $code` would pass a notice-only check while still failing the run. Both are the regression
        # this exists to prevent, so the segment has to carry the notice AND leave.
        branch = workflow.split(marker, 1)[1].split("exit $code", 1)[0]
        self.assertIn("::notice title=Deferred no-op::", branch)
        self.assertIn("exit 0", branch)
        self.assertNotIn("exit 3", branch)

    def test_exit_codes_and_clean_success_keep_their_status(self):
        clean = workday_report("", failed=[], persisted={"inserted": 12, "updated": 28, "unchanged": 0})
        clean["guard_block_reason"] = None
        self.assertEqual(ingest_report.cohort_summary(clean, "0", "workday")["status"], "ok")
        self.assertEqual(ingest_report.cohort_summary(NOOP, "3", "workday")["status"], "deferred_noop")
        self.assertEqual(ingest_report.cohort_summary(ISOLATED, "1", "workday")["status"], "failed")
        self.assertEqual(ingest_report.cohort_summary(NOOP, "1", "workday")["status"], "failed")
        self.assertEqual(ingest_report.cohort_summary(None, "0", "workday")["status"], "no_report")
        self.assertEqual(ingest_report.cohort_summary(None, "", "workday")["status"], "no_report")

    def test_clean_run_has_no_failure_or_noop_heading(self):
        clean = workday_report("", failed=[], persisted={"inserted": 5, "updated": 1, "unchanged": 0})
        clean["guard_block_reason"] = None
        text = render(clean, "0")
        self.assertNotIn("Failed", text)
        self.assertNotIn("No-op", text)
        self.assertNotIn(WHOLE_COHORT, text)


if __name__ == "__main__":
    unittest.main()
