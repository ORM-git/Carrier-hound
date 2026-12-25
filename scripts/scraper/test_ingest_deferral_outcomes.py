"""The three outcomes a cohort can have, and the two clauses that stop "deferred" hiding a failure.

Owner 25 Dec 2026: a fire that reddens because there was nothing to do teaches everyone to ignore red, and
turning red green to fix that makes the signal worse in the other direction. So:

  ok        ran and wrote. Counts toward coverage, aggregate green.
  deferred  rate limited, every selected board pushed to its recorded cooldown. Does not redden the fire and
            does not count toward coverage.
  failed    a board failed, a cohort deferred for a reason other than a recorded cooldown, or a deferred cohort
            deferred twice in a row - the cooldown is not clearing.
"""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from scripts.scraper import ingest_report


BOARDS = ["workday:acme", "workday:globex", "workday:initech"]


def deferred_report(reasons: dict[str, str] | None = None) -> dict:
    """A workday report in which every selected board was deferred, nothing written."""
    reasons = reasons or {b: "persisted cooldown: rate limited" for b in BOARDS}
    return {
        "git_sha": "deadbeef",
        "started_at": "2026-12-25T00:20:00Z",
        "finished_at": "2026-12-25T00:30:00Z",
        "dry_run": False,
        "sources": [],
        "selected_sources": BOARDS,
        "completed_sources": [],
        "failed_sources": [],
        "deferred_sources": [
            {"source": b, "reason": reasons[b], "next_eligible_at": "2026-12-25T04:20:00Z"} for b in BOARDS
        ],
        "guard_block_reason": "noop_deferred: no Workday board was fetched and persisted this run (3 deferred)",
        "outcome": "noop_deferred",
        "db": {"failed_writes": 0, "expired": 0},
        "workday": {"selected": 3, "attempted": 0, "completed": 0, "failed": 0, "truncated": 0, "deferred": 3},
    }


class DeferralOutcomeTests(unittest.TestCase):
    def test_a_recorded_cooldown_is_deferred_not_ok_and_not_failed(self):
        s = ingest_report.cohort_summary(deferred_report(), 3, "workday")
        self.assertEqual(s["status"], "deferred_noop")
        self.assertFalse(s["counts_toward_coverage"], "a deferral wrote nothing, so it cannot count as coverage")
        self.assertIsNone(s["deferral"]["reason"])
        self.assertEqual(s["deferral"]["streak"], 1)
        self.assertTrue(s["deferral"]["recorded_cooldown"])

    def test_deferred_does_not_redden_the_fire_but_still_is_not_green(self):
        s = ingest_report.cohort_summary(deferred_report(), 3, "workday")
        overall, table = ingest_report.aggregate(
            [{"cohort": "non-workday", "status": "ok"}, s], ["non-workday", "workday"])
        self.assertEqual(overall, "deferred")
        self.assertNotEqual(overall, "ok", "a fire that wrote nothing is never green")
        self.assertIn("| workday | deferred_noop | no |", table)
        self.assertIn("Coverage: 1 of 2 cohort(s) wrote; deferred: workday", table)

    def test_all_deferred_exits_zero_only_because_it_is_deferred(self):
        s = ingest_report.cohort_summary(deferred_report(), 3, "workday")
        with tempfile.TemporaryDirectory() as d:
            Path(d, "python-ingest-summary-workday.json").write_text(json.dumps(s), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                code = ingest_report.main(["aggregate", "--dir", d, "--expect", "workday"])
        self.assertEqual(code, 0, "a legitimate deferral is not a red fire")

    def test_a_failure_still_reddens_the_fire(self):
        s = ingest_report.cohort_summary(deferred_report(), 1, "workday")
        self.assertEqual(s["status"], "failed")
        with tempfile.TemporaryDirectory() as d:
            Path(d, "python-ingest-summary-workday.json").write_text(json.dumps(s), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                code = ingest_report.main(["aggregate", "--dir", d, "--expect", "workday"])
        self.assertEqual(code, 1)

    def test_deferral_without_a_recorded_cooldown_is_a_failure(self):
        reasons = {b: "unknown: nothing said why" for b in BOARDS}
        s = ingest_report.cohort_summary(deferred_report(reasons), 3, "workday")
        self.assertEqual(s["status"], "failed", "a deferral we cannot explain is not a rate limit we understand")
        self.assertEqual(s["deferral"]["reason"], "deferred without a recorded cooldown")
        self.assertIn("Ingestion deferral stuck [workday]", " ".join(ingest_report.annotations(s)))

    def test_one_board_without_a_cooldown_makes_the_whole_cohort_red(self):
        reasons = {b: "persisted cooldown: rate limited" for b in BOARDS}
        reasons[BOARDS[2]] = "error: malformed payload"
        s = ingest_report.cohort_summary(deferred_report(reasons), 3, "workday")
        self.assertEqual(s["status"], "failed")

    def test_the_second_consecutive_deferral_is_red(self):
        first = ingest_report.cohort_summary(deferred_report(), 3, "workday", prior_deferral_streak=0)
        self.assertEqual(first["status"], "deferred_noop")
        second = ingest_report.cohort_summary(deferred_report(), 3, "workday",
                                              prior_deferral_streak=first["deferral"]["streak"])
        self.assertEqual(second["status"], "failed", "a cooldown that does not clear is not a rate limit")
        self.assertEqual(second["deferral"]["reason"], "deferred on consecutive runs")
        self.assertEqual(second["deferral"]["streak"], 2)
        overall, _ = ingest_report.aggregate([second], ["workday"])
        self.assertEqual(overall, "failed")

    def test_a_green_run_clears_the_streak(self):
        clean = deferred_report()
        clean.update({"deferred_sources": [], "guard_block_reason": None, "outcome": "ok",
                      "persisted_counts": {"inserted": 4, "updated": 9, "unchanged": 1}})
        s = ingest_report.cohort_summary(clean, 0, "workday", prior_deferral_streak=3)
        self.assertEqual(s["status"], "ok")
        self.assertEqual(s["deferral"]["streak"], 0, "a run that wrote ends the deferral streak")
        self.assertTrue(s["counts_toward_coverage"])

    def test_the_annotation_names_the_boards_and_their_cooldown(self):
        s = ingest_report.cohort_summary(deferred_report(), 3, "workday")
        line = next(a for a in ingest_report.annotations(s) if "Ingestion no-op" in a)
        for board in BOARDS:
            self.assertIn(board, line, "a deferral nobody can name is a deferral nobody can tell from a stuck one")
        self.assertIn("2026-12-25T04:20:00Z", line)

    def test_the_summary_names_them_too_so_the_step_summary_is_readable_without_a_log(self):
        text = ingest_report.render_cohort(ingest_report.cohort_summary(deferred_report(), 3, "workday"))
        for board in BOARDS:
            self.assertIn(board, text)
        self.assertIn("counts toward coverage | no", text)

    def test_streak_file_is_per_cohort_and_tolerates_a_corrupt_file(self):
        """One file per cohort: two cohorts share a run, and one cache key cannot take two savers."""
        with tempfile.TemporaryDirectory() as d:
            workday = str(Path(d, ingest_report.STREAK_FILENAME_TEMPLATE.format(cohort="workday")))
            non = str(Path(d, ingest_report.STREAK_FILENAME_TEMPLATE.format(cohort="non-workday")))
            self.assertNotEqual(workday, non)
            self.assertEqual(ingest_report.read_streak(workday), 0, "missing file is 0, not an error")
            ingest_report.write_streak(workday, 2)
            ingest_report.write_streak(non, 0)
            self.assertEqual(ingest_report.read_streak(workday), 2)
            self.assertEqual(ingest_report.read_streak(non), 0, "each cohort keeps its own count")
            Path(workday).write_text("not json", encoding="utf-8")
            self.assertEqual(ingest_report.read_streak(workday), 0, "a corrupt file must not change an outcome")
            ingest_report.write_streak(workday, 1)
            self.assertEqual(ingest_report.read_streak(workday), 1)

    def test_every_reason_the_runner_writes_is_recognised(self):
        """The three strings the code actually writes, one cell each.

        workday_schedule.py:91 writes "persisted cooldown: ...", workday_schedule.py:147 writes
        "rate-limited stop" (after WORKDAY_STOP_AFTER_CONSECUTIVE_REFUSALS = 8), run_ingestion.py:491 writes
        "run budget". A fourth reason added later must fail a cell here rather than silently turning a real
        deferral into a red fire.
        """
        cases = {
            "persisted cooldown: rate limited": "deferred_noop",
            "run budget": "deferred_noop",
        }
        for reason, expected in cases.items():
            with self.subTest(reason=reason):
                s = ingest_report.cohort_summary(deferred_report({b: reason for b in BOARDS}), 3, "workday")
                self.assertEqual(s["status"], expected, reason)
                self.assertIsNone(s["deferral"]["reason"])

    def test_a_rate_limited_stop_is_a_shut_out_not_a_cooldown(self):
        """Eight refusals in a row is the service refusing us, not pacing us: red, and it says so."""
        s = ingest_report.cohort_summary(deferred_report({b: "rate-limited stop" for b in BOARDS}), 3, "workday")
        self.assertEqual(s["status"], "failed")
        self.assertIn("shut-out", s["deferral"]["reason"])
        line = next(a for a in ingest_report.annotations(s) if "deferral stuck" in a)
        self.assertIn("shut-out", line)
        for board in BOARDS:
            self.assertIn(board, line)

    def test_a_shut_out_does_not_advance_the_streak(self):
        """A red run must not make the next legitimate deferral red for the wrong reason."""
        shut_out = ingest_report.cohort_summary(deferred_report({b: "rate-limited stop" for b in BOARDS}), 3,
                                                "workday", prior_deferral_streak=1)
        self.assertEqual(shut_out["status"], "failed")
        self.assertEqual(shut_out["deferral"]["streak"], 0, "a shut-out is not a deferral, so it ends the streak")
        after = ingest_report.cohort_summary(deferred_report(), 3, "workday",
                                             prior_deferral_streak=shut_out["deferral"]["streak"])
        self.assertEqual(after["status"], "deferred_noop", "the next real deferral is a first deferral again")

    def test_a_streak_that_stays_deferred_stays_red(self):
        third = ingest_report.cohort_summary(deferred_report(), 3, "workday", prior_deferral_streak=2)
        self.assertEqual(third["status"], "failed")
        self.assertEqual(third["deferral"]["streak"], 3, "red does not reset the counter into alternating colours")

    def test_a_reason_the_runner_does_not_write_is_still_red(self):
        s = ingest_report.cohort_summary(deferred_report({b: "error: malformed payload" for b in BOARDS}), 3, "workday")
        self.assertEqual(s["status"], "failed")
        self.assertEqual(s["deferral"]["reason"], "deferred without a recorded cooldown")


if __name__ == "__main__":
    unittest.main()
