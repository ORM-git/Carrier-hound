"""
test_watchdog_gate.py - Comprehensive unit and negative regression tests for watchdog admission gate.
"""

from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
import urllib.error
from unittest.mock import patch, MagicMock
from datetime import datetime, timezone, timedelta
from scripts.scraper.watchdog_gate import (
    main,
    compute_slot_start,
    evaluate_watchdog_admission,
    fetch_workflow_runs_and_jobs,
    parse_iso8601,
    parse_bounded_timing,
    GateVerificationError,
    DEFAULT_OVERDUE_THRESHOLD_SECONDS,
    DEFAULT_ATTEMPT_COOLDOWN_SECONDS,
)


class TestWatchdogGate(unittest.TestCase):

    def test_parse_iso8601(self):
        self.assertIsNone(parse_iso8601(""))
        self.assertIsNone(parse_iso8601(None))
        self.assertIsNone(parse_iso8601("not-a-date"))

        dt_z = parse_iso8601("2026-11-24T01:09:11Z")
        self.assertIsNotNone(dt_z)
        self.assertEqual(dt_z.year, 2026)
        self.assertEqual(dt_z.tzinfo, timezone.utc)

        dt_offset = parse_iso8601("2026-11-24T06:39:11+05:30")
        self.assertIsNotNone(dt_offset)
        self.assertEqual(dt_offset.astimezone(timezone.utc).hour, 1)

    def test_parse_bounded_timing(self):
        self.assertEqual(parse_bounded_timing(None, 240, "CADENCE", 15, 1440), 240)
        self.assertEqual(parse_bounded_timing("", 240, "CADENCE", 15, 1440), 240)
        self.assertEqual(parse_bounded_timing("60", 240, "CADENCE", 15, 1440), 60)

        # Invalid string
        with self.assertRaises(GateVerificationError):
            parse_bounded_timing("not-a-number", 240, "CADENCE", 15, 1440)

        # Under min
        with self.assertRaises(GateVerificationError):
            parse_bounded_timing("10", 240, "CADENCE", 15, 1440)

        # Over max (excessive timing)
        with self.assertRaises(GateVerificationError):
            parse_bounded_timing("2000", 240, "CADENCE", 15, 1440)

    def test_non_watchdog_run_always_admitted(self):
        now = datetime(2026, 11, 24, 5, 0, 0, tzinfo=timezone.utc)
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=False,
            runs=[],
            current_time=now,
        )
        self.assertFalse(skip)
        self.assertIn("Not a watchdog catch-up run", reason)
        self.assertEqual(cohorts, ["non-workday", "workday"])

    def test_verified_first_run_bootstrap_admitted(self):
        now = datetime(2026, 11, 24, 5, 0, 0, tzinfo=timezone.utc)
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=[],
            verified_bootstrap=True,
            current_time=now,
        )
        self.assertFalse(skip)
        self.assertIn("Verified first-run bootstrap", reason)
        self.assertEqual(cohorts, ["non-workday", "workday"])

    def test_missing_credentials_or_unverified_empty_history_fails_closed(self):
        now = datetime(2026, 11, 24, 5, 0, 0, tzinfo=timezone.utc)
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=[],
            verified_bootstrap=False,
            current_time=now,
        )
        self.assertTrue(skip, "Unverified empty history must fail closed")
        self.assertEqual(cohorts, [])

        with self.assertRaises(GateVerificationError):
            fetch_workflow_runs_and_jobs(repo_full_name="", token="some-token")
        with self.assertRaises(GateVerificationError):
            fetch_workflow_runs_and_jobs(repo_full_name="ORM-git/Carrier-hound", token="")

    def test_two_hundred_minute_old_successful_cohort_never_rewritten(self):
        """
        Shared cadence/grace: 240 + 45 = 285 min.
        A cohort that succeeded 200 min ago is fresh (< 285m) and must NOT be rewritten!
        """
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        runs = [
            {
                "id": 100,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T02:40:00Z",  # 200 min ago
            }
        ]
        jobs_by_run_id = {
            100: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ]
        }
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now,
            success_cooldown_seconds=285 * 60,
        )
        self.assertTrue(skip, "200m old successful run is fresh (< 285m) and must not be rewritten")
        self.assertEqual(cohorts, [])
        self.assertIn("Redundant watchdog dispatch", reason)

    def test_exact_threshold_boundary(self):
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        # Exactly 284m ago: fresh (inside 285m window)
        runs_fresh = [
            {
                "id": 101,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T01:16:00Z",  # 284m ago
            }
        ]
        jobs_fresh = {
            101: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ]
        }
        skip_fresh, _, cohorts_fresh = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs_fresh,
            jobs_by_run_id=jobs_fresh,
            current_time=now,
            success_cooldown_seconds=285 * 60,
        )
        self.assertTrue(skip_fresh)
        self.assertEqual(cohorts_fresh, [])

        # 286m ago: overdue (outside 285m window)
        runs_overdue = [
            {
                "id": 102,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T01:14:00Z",  # 286m ago
            }
        ]
        jobs_overdue = {
            102: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ]
        }
        skip_overdue, _, cohorts_overdue = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs_overdue,
            jobs_by_run_id=jobs_overdue,
            current_time=now,
            success_cooldown_seconds=285 * 60,
        )
        self.assertFalse(skip_overdue)
        self.assertEqual(cohorts_overdue, ["non-workday", "workday"])

    def test_dry_run_success_cannot_suppress_stale_ingestion(self):
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        runs = [
            {
                "id": 101,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T05:50:00Z",
            }
        ]
        jobs_by_run_id = {
            101: [
                {"name": "Python ingestion [non-workday] (dry-run)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (dry-run)", "conclusion": "success"},
            ]
        }
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now,
        )
        self.assertFalse(skip, "Fresh dry-run success must NOT suppress stale ingestion")
        self.assertEqual(cohorts, ["non-workday", "workday"])
        self.assertIn("Admission granted", reason)

    def test_other_branch_success_cannot_suppress_stale_ingestion(self):
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        runs = [
            {
                "id": 102,
                "head_branch": "feat/other-branch",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T05:50:00Z",
            }
        ]
        jobs_by_run_id = {
            102: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ]
        }
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now,
        )
        self.assertFalse(skip, "Feature branch success must NOT suppress stale ingestion on main")
        self.assertEqual(cohorts, ["non-workday", "workday"])

    def test_repeated_skipped_runs_cannot_refresh_success(self):
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        runs = [
            {
                "id": 201,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T05:55:00Z",
            },
            {
                "id": 200,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T05:40:00Z",
            },
        ]
        jobs_by_run_id = {
            201: [{"name": "Validate run plan", "conclusion": "success"}],
            200: [{"name": "Validate run plan", "conclusion": "success"}],
        }
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now,
        )
        self.assertFalse(skip, "Repeated skipped runs must not refresh success")
        self.assertEqual(cohorts, ["non-workday", "workday"])

    def test_one_healthy_cohort_cannot_conceal_the_other(self):
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        runs = [
            {
                "id": 301,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "failure",
                "updated_at": "2026-11-24T05:50:00Z",
            },
            {
                "id": 300,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T00:10:00Z",
            },
        ]
        jobs_by_run_id = {
            301: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "failure"},
            ],
            300: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ],
        }

        # Case A: Workday failed 10m ago after a success, so its freshness clock is reset and it runs. The
        # attempt cooldown now only holds back a second consecutive failure, so one failed run cannot turn
        # into a hole the length of the 285m success threshold.
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now,
        )
        self.assertFalse(skip, reason)
        self.assertEqual(cohorts, ["workday"])

        # Case B: Now is 50m after the failure (outside 45m attempt cooldown)
        now_later = now + timedelta(minutes=45)
        skip_later, reason_later, cohorts_later = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now_later,
        )
        # Admission granted ONLY for workday! non-workday is healthy and must NOT be rewritten!
        self.assertFalse(skip_later)
        self.assertEqual(cohorts_later, ["workday"])
        self.assertIn("Admission granted for cohort(s) ['workday']", reason_later)

    def test_stale_success_plus_one_failed_attempt_runs_the_cohort(self):
        now = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)
        runs = [
            {
                "id": 401,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "failure",
                "updated_at": "2026-11-24T05:45:00Z",  # 15m ago
            },
            {
                "id": 400,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": "2026-11-24T00:00:00Z",  # 360m ago
            },
        ]
        jobs_by_run_id = {
            401: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "failure"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "failure"},
            ],
            400: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ],
        }
        # A single failure after a success resets freshness: the cohort runs at the next fire. The 45m
        # attempt cooldown still holds back a second consecutive failure.
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=now,
        )
        self.assertFalse(skip, reason)
        self.assertEqual(cohorts, ["non-workday", "workday"])

    def test_queued_duplicate_serialization_mock(self):
        t0 = datetime(2026, 11, 24, 2, 0, 0, tzinfo=timezone.utc)
        t_finish_run1 = t0 + timedelta(minutes=15)
        t_admit_run2 = t_finish_run1 + timedelta(seconds=10)

        runs = [
            {
                "id": 501,
                "head_branch": "main",
                "status": "completed",
                "conclusion": "success",
                "updated_at": t_finish_run1.strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
        ]
        jobs_by_run_id = {
            501: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ]
        }

        skip_run2, reason_run2, cohorts_run2 = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs_by_run_id,
            current_time=t_admit_run2,
        )
        self.assertTrue(skip_run2)
        self.assertIn("Redundant watchdog dispatch", reason_run2)
        self.assertEqual(cohorts_run2, [])

    @patch("urllib.request.urlopen")
    def test_fetch_runs_and_jobs_api_errors_fail_closed(self, mock_urlopen):
        # 401 Unauthorized
        mock_urlopen.side_effect = urllib.error.HTTPError("https://api.github.com", 401, "Unauthorized", {}, None)
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("401", str(ctx.exception))

        # 403 Forbidden
        mock_urlopen.side_effect = urllib.error.HTTPError("https://api.github.com", 403, "Forbidden", {}, None)
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("403", str(ctx.exception))

        # 429 Rate Limit
        mock_urlopen.side_effect = urllib.error.HTTPError("https://api.github.com", 429, "Too Many Requests", {}, None)
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("429", str(ctx.exception))

        # Timeout
        mock_urlopen.side_effect = TimeoutError("Connection timed out")
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("timed out", str(ctx.exception))

    @patch("urllib.request.urlopen")
    def test_fetch_runs_and_jobs_schema_validation_failures(self, mock_urlopen):
        # 1. API 200 {} (empty object)
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = b"{}"
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("missing or malformed 'workflow_runs'", str(ctx.exception))

        # 2. Wrong field types (workflow_runs is string)
        mock_resp.read.return_value = b'{"workflow_runs": "not-a-list", "total_count": 0}'
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("missing or malformed 'workflow_runs'", str(ctx.exception))

        # 3. Nonzero total_count with empty page
        mock_resp.read.return_value = b'{"workflow_runs": [], "total_count": 5}'
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("Inconsistent runs API response: nonzero total_count", str(ctx.exception))

    @patch("urllib.request.urlopen")
    def test_fetch_runs_and_jobs_empty_jobs_fails_closed(self, mock_urlopen):
        mock_runs_resp = MagicMock()
        mock_runs_resp.status = 200
        mock_runs_resp.read.return_value = json.dumps({
            "total_count": 1,
            "workflow_runs": [
                {"id": 999, "head_branch": "main", "status": "completed", "conclusion": "failure"}
            ]
        }).encode("utf-8")

        mock_jobs_resp = MagicMock()
        mock_jobs_resp.status = 200
        mock_jobs_resp.read.return_value = json.dumps({
            "jobs": []  # Empty jobs list for a completed run
        }).encode("utf-8")

        mock_urlopen.return_value.__enter__.side_effect = [mock_runs_resp, mock_jobs_resp]

        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("empty jobs list", str(ctx.exception))

    @patch("urllib.request.urlopen")
    def test_pagination_failure_fails_closed(self, mock_urlopen):
        # Page 1 succeeds with 30 runs, total_count 100
        mock_page1 = MagicMock()
        mock_page1.status = 200
        mock_page1.read.return_value = json.dumps({
            "total_count": 100,
            "workflow_runs": [
                {"id": i, "head_branch": "main", "status": "completed", "conclusion": "success"}
                for i in range(1, 31)
            ]
        }).encode("utf-8")

        # Page 2 fails with 500
        mock_page2_err = urllib.error.HTTPError("https://api.github.com", 500, "Internal Server Error", {}, None)

        mock_urlopen.side_effect = [
            MagicMock(__enter__=MagicMock(return_value=mock_page1)),
            mock_page2_err,
        ]

        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token")
        self.assertIn("500", str(ctx.exception))

    @patch("urllib.request.urlopen")
    def test_total_count_1_foreign_branch_run_fails_closed_and_never_admits_cohorts(self, mock_urlopen):
        # total_count 1 + one completed foreign-branch run must fail closed and never admit either cohort
        mock_runs_resp = MagicMock()
        mock_runs_resp.status = 200
        mock_runs_resp.read.return_value = json.dumps({
            "total_count": 1,
            "workflow_runs": [
                {
                    "id": 101,
                    "head_branch": "feat/foreign-branch",
                    "status": "completed",
                    "conclusion": "success",
                    "created_at": "2026-11-24T05:00:00Z",
                    "updated_at": "2026-11-24T05:20:00Z",
                }
            ]
        }).encode("utf-8")
        mock_urlopen.return_value.__enter__.return_value = mock_runs_resp

        # 1. fetch_workflow_runs_and_jobs must raise GateVerificationError
        with self.assertRaises(GateVerificationError) as ctx:
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "fake-token", branch="main")
        self.assertIn("Inconsistent runs evidence", str(ctx.exception))

        # 2. main() with GITHUB_OUTPUT must write skip=true and admitted_cohorts=[]
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as tf:
            tf_path = tf.name
        try:
            with patch.dict(os.environ, {
                "IS_WATCHDOG": "true",
                "GITHUB_TOKEN": "fake-token",
                "GITHUB_REPOSITORY": "ORM-git/Carrier-hound",
                "GITHUB_OUTPUT": tf_path,
                "TARGET_COHORT": "both",
            }):
                code = main()
                self.assertEqual(code, 1)

            with open(tf_path, "r", encoding="utf-8") as f:
                content = f.read()
            self.assertIn("skip=true", content)
            self.assertIn("admitted_cohorts=[]", content)
        finally:
            if os.path.exists(tf_path):
                os.remove(tf_path)


class TestPerSlotAdmission(unittest.TestCase):
    """1 Jan 2027: freshness is measured from the start of the current slot, not a rolling 240+45 window.

    Measured over 28 Dec - 1 Jan, the lane produced no run at all for the 00:20 or the 12:20 slot. The cause
    was this arithmetic: a catch-up run at 22:47 succeeded 93 minutes before the 00:20 fire, 93 < 285, so the
    00:20 fire was skipped as "redundant" and the slot was lost with nothing failing.
    """

    def _run(self, run_id: int, updated_at: str) -> dict:
        return {
            "id": run_id,
            "head_branch": "main",
            "status": "completed",
            "conclusion": "success",
            "updated_at": updated_at,
        }

    def _jobs(self, run_id: int) -> dict:
        return {
            run_id: [
                {"name": "Python ingestion [non-workday] (write-production-expire)", "conclusion": "success"},
                {"name": "Python ingestion [workday] (write-production-expire)", "conclusion": "success"},
            ]
        }

    def test_slot_start_anchors_on_the_declared_fires(self):
        # 00:20, 06:20, 12:20, 18:20 are the slot boundaries for a 6-hour slot anchored at :20.
        self.assertEqual(
            compute_slot_start(datetime(2027, 1, 1, 1, 39, tzinfo=timezone.utc), 6, 20),
            datetime(2027, 1, 1, 0, 20, tzinfo=timezone.utc),
        )
        self.assertEqual(
            compute_slot_start(datetime(2027, 1, 1, 18, 50, tzinfo=timezone.utc), 6, 20),
            datetime(2027, 1, 1, 18, 20, tzinfo=timezone.utc),
        )
        # Before the minute has come round, the slot that is running is the previous one.
        self.assertEqual(
            compute_slot_start(datetime(2027, 1, 1, 6, 10, tzinfo=timezone.utc), 6, 20),
            datetime(2027, 1, 1, 0, 20, tzinfo=timezone.utc),
        )
        # Exactly on the boundary is the new slot, not the old one.
        self.assertEqual(
            compute_slot_start(datetime(2027, 1, 1, 6, 20, tzinfo=timezone.utc), 6, 20),
            datetime(2027, 1, 1, 6, 20, tzinfo=timezone.utc),
        )

    def test_a_previous_slot_success_does_not_satisfy_this_slot(self):
        # now = 01:39Z, so the 00:20 slot began 79 minutes ago. The 22:47 run is 172 minutes old: inside the
        # old 285-minute window, outside this slot.
        now = datetime(2027, 1, 1, 1, 39, tzinfo=timezone.utc)
        runs = [self._run(279, "2026-12-31T22:47:53Z")]
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=self._jobs(279),
            current_time=now,
            success_cooldown_seconds=79 * 60,
        )
        self.assertFalse(skip, "a run from the previous slot must not make this slot skip")
        self.assertEqual(cohorts, ["non-workday", "workday"])

    def test_a_run_inside_this_slot_skips(self):
        # Same instant, but the run landed at 00:31Z - inside the 00:20 slot.
        now = datetime(2027, 1, 1, 1, 39, tzinfo=timezone.utc)
        runs = [self._run(280, "2027-01-01T00:31:00Z")]
        skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=self._jobs(280),
            current_time=now,
            success_cooldown_seconds=79 * 60,
        )
        self.assertTrue(skip)
        self.assertIn("Redundant watchdog dispatch", reason)
        self.assertEqual(cohorts, [])

    def test_scheduled_fire_passes_the_same_slot_test(self):
        """A schedule delivery that duplicates a slot the dispatcher already ran must skip, not run again."""
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as tf:
            tf_path = tf.name
        try:
            slot_start = datetime.now(timezone.utc) - timedelta(minutes=30)
            inside = slot_start + timedelta(minutes=5)
            with patch("scripts.scraper.watchdog_gate.compute_slot_start", return_value=slot_start), \
                 patch("scripts.scraper.watchdog_gate.fetch_workflow_runs_and_jobs",
                       return_value=([self._run(281, inside.strftime("%Y-%m-%dT%H:%M:%SZ"))], self._jobs(281), False)), \
                 patch.dict(os.environ, {
                     "EVENT": "schedule",
                     "IS_WATCHDOG": "false",
                     "GITHUB_TOKEN": "fake-token",
                     "GITHUB_REPOSITORY": "ORM-git/Carrier-hound",
                     "GITHUB_OUTPUT": tf_path,
                     "TARGET_COHORT": "both",
                 }, clear=False):
                code = main()
            self.assertEqual(code, 0)
            content = open(tf_path, encoding="utf-8").read()
            self.assertIn("skip=true", content)
            self.assertIn("Redundant scheduled dispatch", content)
        finally:
            if os.path.exists(tf_path):
                os.remove(tf_path)

    def test_watchdog_dispatch_for_a_missed_slot_is_admitted(self):
        """The dispatcher wiring: main() must measure freshness from the slot, not from a fixed window.

        A run at 22:47 and a fire at 00:20 is 93 minutes - inside the old 285-minute window and outside the
        slot - so this is the case that lost the 00:20 slot four days running.
        """
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as tf:
            tf_path = tf.name
        try:
            slot_start = datetime.now(timezone.utc) - timedelta(minutes=20)
            previous = slot_start - timedelta(minutes=90)
            with patch("scripts.scraper.watchdog_gate.compute_slot_start", return_value=slot_start), \
                 patch("scripts.scraper.watchdog_gate.fetch_workflow_runs_and_jobs",
                       return_value=([self._run(282, previous.strftime("%Y-%m-%dT%H:%M:%SZ"))], self._jobs(282), False)), \
                 patch.dict(os.environ, {
                     "EVENT": "workflow_dispatch",
                     "IS_WATCHDOG": "true",
                     "GITHUB_TOKEN": "fake-token",
                     "GITHUB_REPOSITORY": "ORM-git/Carrier-hound",
                     "GITHUB_OUTPUT": tf_path,
                     "TARGET_COHORT": "both",
                 }, clear=False):
                code = main()
            self.assertEqual(code, 0)
            content = open(tf_path, encoding="utf-8").read()
            self.assertIn("skip=false", content)
            self.assertIn("Admission granted", content)
        finally:
            if os.path.exists(tf_path):
                os.remove(tf_path)

    def test_scheduled_fire_fails_open_when_the_history_cannot_be_read(self):
        """The cron is the fallback trigger: an API blip must not silently disable it."""
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as tf:
            tf_path = tf.name
        try:
            with patch("scripts.scraper.watchdog_gate.fetch_workflow_runs_and_jobs",
                       side_effect=GateVerificationError("GitHub API HTTP 403 fetching runs: rate limited")), \
                 patch.dict(os.environ, {
                     "EVENT": "schedule",
                     "IS_WATCHDOG": "false",
                     "GITHUB_TOKEN": "fake-token",
                     "GITHUB_REPOSITORY": "ORM-git/Carrier-hound",
                     "GITHUB_OUTPUT": tf_path,
                     "TARGET_COHORT": "both",
                 }, clear=False):
                code = main()
            self.assertEqual(code, 0)
            content = open(tf_path, encoding="utf-8").read()
            self.assertIn("skip=false", content)
            self.assertIn("admitted without verification", content)
            self.assertIn('admitted_cohorts=["non-workday", "workday"]', content)
        finally:
            if os.path.exists(tf_path):
                os.remove(tf_path)


if __name__ == "__main__":
    unittest.main()


class TestFailureResetsFreshness(unittest.TestCase):
    """A failed attempt resets the freshness clock.

    Freshness measured only from the last success turns one failed run into a hole the length of the
    threshold, and the green run that follows it looks healthy while having done nothing. On 2026-12-11 the
    non-workday cohort failed at 10:25Z and the 10:47Z fire skipped as redundant because the gate counted the
    07:47Z success, 181 minutes earlier.
    """

    NOW = datetime(2026, 11, 24, 6, 0, 0, tzinfo=timezone.utc)

    def _iso(self, minutes_ago: int) -> str:
        return (self.NOW - timedelta(minutes=minutes_ago)).isoformat().replace("+00:00", "Z")

    def _job(self, cohort: str, conclusion: str, ingest_step: str = "success") -> dict:
        return {
            "name": f"Python ingestion [{cohort}] (write-production-expire)",
            "conclusion": conclusion,
            "steps": [
                {"name": "Run ingestion", "conclusion": ingest_step},
                {"name": "Cohort summary", "conclusion": "success"},
            ],
        }

    def _admit(self, runs, jobs):
        return evaluate_watchdog_admission(
            is_watchdog=True,
            runs=runs,
            jobs_by_run_id=jobs,
            target_cohort="non-workday",
            current_time=self.NOW,
            success_cooldown_seconds=285 * 60,
            attempt_cooldown_seconds=45 * 60,
        )

    def test_a_failure_eighty_two_minutes_after_a_success_makes_the_next_fire_run(self):
        # success at T (102m ago), failure at T+82 (20m ago), fire now: must run, not skip.
        runs = [
            {"id": 1, "head_branch": "main", "status": "completed", "conclusion": "success", "updated_at": self._iso(102)},
            {"id": 2, "head_branch": "main", "status": "completed", "conclusion": "failure", "updated_at": self._iso(20)},
        ]
        jobs = {
            1: [self._job("non-workday", "success")],
            2: [self._job("non-workday", "failure", ingest_step="failure")],
        }
        skip, reason, cohorts = self._admit(runs, jobs)
        self.assertFalse(skip, reason)
        self.assertEqual(cohorts, ["non-workday"])

    def test_a_success_alone_still_skips(self):
        runs = [
            {"id": 1, "head_branch": "main", "status": "completed", "conclusion": "success", "updated_at": self._iso(102)},
        ]
        skip, _, cohorts = self._admit(runs, {1: [self._job("non-workday", "success")]})
        self.assertTrue(skip, "the skip exists to stop redundant dispatches and must survive this change")
        self.assertEqual(cohorts, [])

    def test_two_failures_in_a_row_still_honour_the_attempt_cooldown(self):
        runs = [
            {"id": 1, "head_branch": "main", "status": "completed", "conclusion": "success", "updated_at": self._iso(200)},
            {"id": 2, "head_branch": "main", "status": "completed", "conclusion": "failure", "updated_at": self._iso(30)},
            {"id": 3, "head_branch": "main", "status": "completed", "conclusion": "failure", "updated_at": self._iso(20)},
        ]
        jobs = {
            1: [self._job("non-workday", "success")],
            2: [self._job("non-workday", "failure", ingest_step="failure")],
            3: [self._job("non-workday", "failure", ingest_step="failure")],
        }
        skip, reason, cohorts = self._admit(runs, jobs)
        self.assertTrue(skip, "a rapid retry loop is still held back")
        self.assertIn("Attempt cooldown", reason)
        self.assertEqual(cohorts, [])

    def test_a_later_step_failing_does_not_reset_freshness(self):
        # The ingest step succeeded, so the data is fresh; a report or upload step failing must not re-fetch.
        runs = [
            {"id": 1, "head_branch": "main", "status": "completed", "conclusion": "success", "updated_at": self._iso(102)},
            {"id": 2, "head_branch": "main", "status": "completed", "conclusion": "failure", "updated_at": self._iso(20)},
        ]
        jobs = {
            1: [self._job("non-workday", "success")],
            2: [self._job("non-workday", "failure", ingest_step="success")],
        }
        skip, reason, cohorts = self._admit(runs, jobs)
        self.assertTrue(skip, reason)
        self.assertEqual(cohorts, [])

    def test_a_cancelled_ingest_counts_as_a_failed_attempt(self):
        runs = [
            {"id": 1, "head_branch": "main", "status": "completed", "conclusion": "success", "updated_at": self._iso(102)},
            {"id": 2, "head_branch": "main", "status": "completed", "conclusion": "cancelled", "updated_at": self._iso(20)},
        ]
        jobs = {
            1: [self._job("non-workday", "success")],
            2: [self._job("non-workday", "cancelled", ingest_step="cancelled")],
        }
        skip, reason, cohorts = self._admit(runs, jobs)
        self.assertFalse(skip, reason)
        self.assertEqual(cohorts, ["non-workday"])


class _Resp:
    """The two attributes fetch_workflow_runs_and_jobs reads from a urlopen response."""

    def __init__(self, payload: bytes):
        self.status = 200
        self._payload = payload

    def read(self) -> bytes:
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class TestDecisionWindow(unittest.TestCase):
    """Run 52856097735, 30 Dec 2026: one transient 502 on a five-day-old run killed an entire fire.

    The gate fetched jobs for every run in a thirty-run sweep, so any single bad response anywhere in that sweep
    failed the fire closed. The decision only ever reads the latest success inside the freshness threshold and the
    latest attempt inside the attempt cooldown, so a run older than both together cannot change it and is no longer
    asked about. Inside the window nothing is softened: a fetch that fails there still raises.
    """

    NOW = datetime(2026, 12, 30, 22, 49, 0, tzinfo=timezone.utc)
    OLD_RUN = 51772928861  # created 25 Dec, five days before the fire that died on it

    def _run(self, run_id: int, minutes_ago: int) -> dict:
        stamp = (self.NOW - timedelta(minutes=minutes_ago)).isoformat().replace("+00:00", "Z")
        return {
            "id": run_id,
            "head_branch": "main",
            "status": "completed",
            "conclusion": "success",
            "created_at": stamp,
            "updated_at": stamp,
        }

    def _jobs(self, conclusion: str = "success") -> dict:
        return {
            "jobs": [
                {
                    "name": "Python ingestion [non-workday] (write-production-expire)",
                    "status": "completed",
                    "conclusion": conclusion,
                    "steps": [{"name": "Run ingestion", "conclusion": conclusion}],
                }
            ]
        }

    def _urlopen(self, runs, fail_ids=(), calls=None):
        def _open(req, timeout=0):
            url = getattr(req, "full_url", str(req))
            if calls is not None:
                calls.append(url)
            if "/actions/workflows/" in url:
                return _Resp(json.dumps({"total_count": len(runs), "workflow_runs": runs}).encode())
            for rid in fail_ids:
                if f"/runs/{rid}/jobs" in url:
                    raise urllib.error.HTTPError(url, 502, "Bad Gateway", {}, None)
            return _Resp(json.dumps(self._jobs()).encode())

        return _open

    def test_a_502_on_a_five_day_old_run_does_not_deny_the_fire(self):
        # The incident. #51772928861 was five days old when its jobs fetch answered 502 and killed run 52856097735.
        runs = [self._run(52856097735, 2), self._run(self.OLD_RUN, 5 * 24 * 60)]
        with patch("urllib.request.urlopen", self._urlopen(runs, fail_ids={self.OLD_RUN})):
            fetched_runs, jobs, bootstrap = fetch_workflow_runs_and_jobs(
                "ORM-git/Carrier-hound", "token", now=self.NOW
            )
        self.assertFalse(bootstrap)
        self.assertNotIn(self.OLD_RUN, jobs)
        self.assertIn(52856097735, jobs)

    def test_a_run_outside_the_window_is_never_fetched(self):
        runs = [self._run(self.OLD_RUN, 5 * 24 * 60)]
        calls: list = []
        with patch("urllib.request.urlopen", self._urlopen(runs, calls=calls)):
            fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token", now=self.NOW)
        self.assertEqual(len(calls), 1, calls)
        self.assertIn("/actions/workflows/", calls[0])
        self.assertNotIn(f"/runs/{self.OLD_RUN}/jobs", " ".join(calls))

    def test_a_502_inside_the_window_still_fails_closed(self):
        # No softening inside the window: whether the failing run is the newest or an older one, the fire fails
        # closed exactly as it did before the window existed.
        newest, older = 52856097735, 52850000000
        for failing, label in ((newest, "newest"), (older, "older")):
            runs = [self._run(newest, 2), self._run(older, 300)]
            with patch("urllib.request.urlopen", self._urlopen(runs, fail_ids={failing})):
                with self.assertRaises(GateVerificationError) as ctx:
                    fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token", now=self.NOW)
            self.assertIn(f"Failed to fetch jobs for run #{failing}", str(ctx.exception), label)

    def test_a_verified_success_inside_the_threshold_still_refuses_a_catch_up(self):
        runs = [self._run(52856097735, 200)]
        with patch("urllib.request.urlopen", self._urlopen(runs)):
            fetched_runs, jobs, _ = fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token", now=self.NOW)
        should_skip, reason, cohorts = evaluate_watchdog_admission(
            is_watchdog=True,
            runs=fetched_runs,
            jobs_by_run_id=jobs,
            target_cohort="non-workday",
            current_time=self.NOW,
        )
        self.assertTrue(should_skip, reason)
        self.assertEqual(cohorts, [])
        self.assertIn("succeeded 200m ago", reason)

    def test_a_verified_newest_run_with_an_older_failed_fetch_fails_closed(self):
        # The case that keeps the window from widening the decision: the newest run verified a success 200 minutes
        # ago, and a run 300 minutes old inside the window cannot be fetched. If that run were treated as "no
        # evidence" the cohort would read as fresh and a second run could start straight after one that may have
        # succeeded. It raises instead, so the fire never reaches the decision.
        newest, older = 52856097735, 52850000000
        runs = [self._run(newest, 200), self._run(older, 300)]
        with patch("urllib.request.urlopen", self._urlopen(runs, fail_ids={older})):
            with self.assertRaises(GateVerificationError) as ctx:
                fetch_workflow_runs_and_jobs("ORM-git/Carrier-hound", "token", now=self.NOW)
        self.assertIn(f"Failed to fetch jobs for run #{older}", str(ctx.exception))
