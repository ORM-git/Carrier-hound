"""A cancelled python cohort run must leave a closed ingest_runs row.

Every assertion reads the request the code actually sends.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import os
import sys
import unittest
from urllib.parse import unquote
from unittest.mock import patch

from scripts.scraper import run_ingestion

BASE = "https://example.supabase.co"
KEY = "k" * 40
CREDS = (BASE, KEY)


class FakeResponse:
    def __init__(self, status_code: int = 201, payload=None) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self):
        if self._payload is None:
            raise ValueError("no json")
        return self._payload


class Http:
    """Stands in for httpx.post / httpx.patch and keeps every call."""

    def __init__(self, responses=None) -> None:
        self.calls: list[dict] = []
        self._responses = list(responses or [])

    def _record(self, method, url, **kwargs):
        self.calls.append({"method": method, "url": url, **kwargs})
        if self._responses:
            return self._responses.pop(0)
        return FakeResponse(201, [{"id": "row-1"}])

    def post(self, url, **kwargs):
        return self._record("POST", url, **kwargs)

    def patch(self, url, **kwargs):
        return self._record("PATCH", url, **kwargs)

    def methods(self):
        return [c["method"] for c in self.calls]


class StartTests(unittest.TestCase):
    def test_start_posts_a_running_row_that_names_its_cycle(self) -> None:
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            row_id = run_ingestion.start_ingest_run(CREDS, "non-workday", "48825773115")

        self.assertEqual(row_id, "row-1")
        self.assertEqual(http.methods(), ["POST"])
        call = http.calls[0]
        self.assertEqual(call["url"], f"{BASE}/rest/v1/ingest_runs")
        row = call["json"][0]
        self.assertEqual(row["status"], "running")
        self.assertIn("started_at", row)
        # The coverage block rides inside per_source_counts: production has no top-level coverage column and
        # a body with an unknown key is a 400 that writes nothing.
        self.assertNotIn("coverage", row)
        coverage = row["per_source_counts"]["coverage"]
        self.assertEqual(coverage["cycle_id"], "48825773115-python")
        self.assertEqual(coverage["shard_id"], 0)
        self.assertEqual(coverage["expected_shards"], 2)
        self.assertEqual(call["headers"]["Prefer"], "return=representation")

    def test_a_failed_start_does_not_raise(self) -> None:
        http = Http([FakeResponse(500, {"message": "nope"})])
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            self.assertIsNone(run_ingestion.start_ingest_run(CREDS, "workday", "r1"))

    def test_no_credentials_writes_nothing(self) -> None:
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post):
            self.assertIsNone(run_ingestion.start_ingest_run(None, "workday", "r1"))
        self.assertEqual(http.calls, [])


class RecordTests(unittest.TestCase):
    def report(self):
        return {
            "cohort": "non-workday",
            "started_at": "2026-12-11T16:30:43+00:00",
            "finished_at": "2026-12-11T16:41:00+00:00",
            "sources": [{"source": "greenhouse-stripe", "source_type": "greenhouse", "inserted": 2, "updated": 1}],
        }

    def test_the_finished_row_closes_the_open_row_instead_of_inserting_a_second_one(self) -> None:
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            ok = run_ingestion.record_ingest_run(CREDS, self.report(), row_id="row-1")

        self.assertTrue(ok)
        self.assertEqual(http.methods(), ["PATCH"])
        call = http.calls[0]
        self.assertEqual(call["url"], f"{BASE}/rest/v1/ingest_runs?id=eq.row-1")
        self.assertEqual(call["json"]["status"], "success")
        self.assertEqual(call["json"]["finished_at"], "2026-12-11T16:41:00+00:00")
        self.assertEqual(call["json"]["companies_processed"], 1)

    def test_without_an_open_row_the_finished_row_is_inserted_as_before(self) -> None:
        http = Http([FakeResponse(201, None)])
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            self.assertTrue(run_ingestion.record_ingest_run(CREDS, self.report(), row_id=None))
        self.assertEqual(http.methods(), ["POST"])


class CloseTests(unittest.TestCase):
    def state(self):
        return {"credentials": CREDS, "row": "row-1", "closed": False}

    def test_close_run_writes_cancelled_once_and_never_twice(self) -> None:
        http = Http()
        state = self.state()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            self.assertTrue(run_ingestion._close_run(state, "cancelled", "cancelled by signal 15"))
            self.assertFalse(run_ingestion._close_run(state, "failed", "late"))

        self.assertEqual(http.methods(), ["PATCH"])
        self.assertEqual(http.calls[0]["json"]["status"], "cancelled")
        self.assertEqual(http.calls[0]["json"]["error"], "cancelled by signal 15")
        self.assertIn("finished_at", http.calls[0]["json"])

    def test_the_signal_handler_closes_the_row_and_exits_130(self) -> None:
        http = Http()
        state = self.state()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch), \
             patch.object(run_ingestion.signal, "signal") as registered:
            run_ingestion.install_cancel_handler(state)
            installed = {call.args[0]: call.args[1] for call in registered.call_args_list}
            handler = installed[run_ingestion.signal.SIGTERM]
            with self.assertRaises(SystemExit) as raised:
                handler(15, None)

        self.assertEqual(raised.exception.code, 130)
        self.assertEqual(http.calls[0]["json"]["status"], "cancelled")
        self.assertIn("signal 15", http.calls[0]["json"]["error"])
        self.assertTrue(state["closed"])

    def test_close_stale_touches_only_rows_left_open(self) -> None:
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            self.assertTrue(run_ingestion.close_stale_ingest_runs(CREDS))

        # Two sweeps, one per status: a killed run and a run that recorded its failure and then died.
        self.assertEqual([c["url"].split("?", 1)[1].split("&", 1)[0] for c in http.calls],
                         ["status=eq.running", "status=eq.failed"])
        for call in http.calls:
            self.assertIn("finished_at=is.null", call["url"])
            self.assertIn("started_at=lt.", call["url"])
            self.assertIn("%2B00%3A00", call["url"])  # the plus in +00:00 must be encoded
        self.assertEqual(http.calls[0]["json"]["status"], "interrupted")

    def test_a_failed_row_is_closed_without_rewriting_its_status(self) -> None:
        # The 14 Dec shape: status failed, finished_at null. Three of them sat open and were invisible to a sweep that
        # only looked for "running", so every "how many runs are open" answer said 4 instead of 1.
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            self.assertTrue(run_ingestion.close_stale_ingest_runs(CREDS))

        body = http.calls[1]["json"]
        self.assertNotIn("status", body)  # failed stays failed: the failure is the fact
        self.assertIn("finished_at", body)
        self.assertIn("not when the run ended", body["error"])

    def test_no_duration_is_invented_for_either_status(self) -> None:
        # A duration computed from the moment the reaper noticed would read as a real measurement for the life of the
        # table, so neither sweep writes one.
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            run_ingestion.close_stale_ingest_runs(CREDS)

        for call in http.calls:
            self.assertNotIn("duration_seconds", call["json"])

    def cutoff_of(self, url: str) -> datetime:
        raw = url.split("started_at=lt.", 1)[1]
        return datetime.fromisoformat(unquote(raw))

    def test_the_default_window_is_three_hours_not_zero(self) -> None:
        # QA set the window to 0 and every other test still passed, so the window itself is pinned here:
        # a zero window closes a live concurrent cohort as "interrupted" at the next run's start.
        self.assertEqual(run_ingestion.RUN_RECORD_STALE_AFTER_MINUTES, 180)
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            run_ingestion.close_stale_ingest_runs(CREDS)

        cutoff = self.cutoff_of(http.calls[0]["url"])
        expected = datetime.now(timezone.utc) - timedelta(minutes=180)
        self.assertLess(abs((cutoff - expected).total_seconds()), 120)
        # and it is nowhere near "now": a row ten minutes old must never be matched
        self.assertGreater((datetime.now(timezone.utc) - cutoff).total_seconds(), 179 * 60)

    def test_an_explicit_window_moves_the_cutoff_with_it(self) -> None:
        http = Http()
        with patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch):
            run_ingestion.close_stale_ingest_runs(CREDS, max_age_minutes=10)

        cutoff = self.cutoff_of(http.calls[0]["url"])
        expected = datetime.now(timezone.utc) - timedelta(minutes=10)
        self.assertLess(abs((cutoff - expected).total_seconds()), 120)


class WiringTests(unittest.TestCase):
    ARGV = ["run_ingestion", "--cohort", "non-workday", "--write-to-database", "--production", "--expire"]

    def env(self):
        return patch.dict(os.environ, {
            "NEXT_PUBLIC_SUPABASE_URL": BASE,
            "SUPABASE_SERVICE_ROLE_KEY": KEY,
            "GITHUB_RUN_ID": "48825773115",
        })

    def test_main_opens_the_row_before_the_run_and_closes_it_after(self) -> None:
        http = Http()
        clean = {"cohort": "non-workday", "started_at": "2026-12-11T16:30:43+00:00",
                 "finished_at": "2026-12-11T16:41:00+00:00", "sources": []}
        with patch.object(sys, "argv", self.ARGV), self.env(), \
             patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch), \
             patch.object(run_ingestion.signal, "signal"), \
             patch.object(run_ingestion.asyncio, "run", return_value=clean):
            run_ingestion.main()

        self.assertEqual(http.methods(), ["PATCH", "PATCH", "POST", "PATCH"])  # close_stale (running + failed), start, finish
        self.assertEqual(http.calls[2]["json"][0]["status"], "running")
        self.assertEqual(http.calls[3]["url"], f"{BASE}/rest/v1/ingest_runs?id=eq.row-1")
        self.assertEqual(http.calls[3]["json"]["status"], "success")

    def test_a_cancelled_run_closes_its_row_as_cancelled(self) -> None:
        http = Http()
        with patch.object(sys, "argv", self.ARGV), self.env(), \
             patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch), \
             patch.object(run_ingestion.signal, "signal"), \
             patch.object(run_ingestion.asyncio, "run", side_effect=KeyboardInterrupt()):
            with self.assertRaises(KeyboardInterrupt):
                run_ingestion.main()

        self.assertEqual(http.methods(), ["PATCH", "PATCH", "POST", "PATCH"])  # close_stale (running + failed), start, close
        self.assertEqual(http.calls[3]["json"]["status"], "cancelled")
        self.assertIn("KeyboardInterrupt", http.calls[3]["json"]["error"])

    def test_a_failed_finished_report_still_closes_the_row(self) -> None:
        http = Http()
        clean = {"cohort": "non-workday", "started_at": "2026-12-11T16:30:43+00:00",
                 "finished_at": "2026-12-11T16:41:00+00:00", "sources": []}
        with patch.object(sys, "argv", self.ARGV), self.env(), \
             patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch), \
             patch.object(run_ingestion.signal, "signal"), \
             patch.object(run_ingestion, "record_ingest_run", return_value=False), \
             patch.object(run_ingestion.asyncio, "run", return_value=clean):
            run_ingestion.main()

        # close_stale, start, then the fallback close: the row does not stay "running" until the sweep
        self.assertEqual(http.methods(), ["PATCH", "PATCH", "POST", "PATCH"])  # close_stale (running + failed), start, close
        body = http.calls[3]["json"]
        self.assertEqual(body["status"], "success")
        self.assertIn("without per-source counts", body["error"])

    def test_a_dry_run_writes_no_row(self) -> None:
        http = Http()
        with patch.object(sys, "argv", ["run_ingestion", "--cohort", "workday"]), self.env(), \
             patch.object(run_ingestion.httpx, "post", http.post), \
             patch.object(run_ingestion.httpx, "patch", http.patch), \
             patch.object(run_ingestion.asyncio, "run", return_value={"sources": []}):
            run_ingestion.main()
        self.assertEqual(http.calls, [])


if __name__ == "__main__":
    unittest.main()
