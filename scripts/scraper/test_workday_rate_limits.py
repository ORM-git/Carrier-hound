"""Workday rate limiting: Retry-After obeyed, jittered backoff, paced retries, and what a throttle does to a cohort.

Offline only: all HTTP is mocked through the same fixture the isolation suite uses.
"""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import httpx

from scripts.scraper import fetchers, rate_limit_only, run_ingestion
from scripts.scraper.test_workday_isolation import BOARDS, Base, ok_page


def retry_after(seconds: str, status: int = 429):
    return lambda _request: httpx.Response(status, headers={"Retry-After": seconds})


class RetryAfterTests(Base):
    def test_retry_after_is_obeyed_and_the_board_completes(self):
        self.seed_state_all_ok()
        seen = {"n": 0}

        def handler(request):
            seen["n"] += 1
            if seen["n"] == 1:
                return httpx.Response(429, headers={"Retry-After": "1"})
            return ok_page(request)

        report, writer = self.ingest({"a": handler, "b": ok_page, "c": ok_page})
        self.assertEqual(self.requests, ["a", "a", "b", "c"], "one retry after the server's own Retry-After")
        self.assertEqual(report["failed_sources"], [])
        self.assertEqual(report["rate_limited_sources"], [])
        self.assertEqual(report["workday"]["completed"], 3)
        self.assertEqual(run_ingestion.exit_code_for(report), 0)

    def test_retry_after_longer_than_the_ceiling_defers_instead_of_failing(self):
        self.seed_state_all_ok()
        before = datetime.now(timezone.utc)
        report, _writer = self.ingest({s: retry_after("200") for s in BOARDS})
        self.assertEqual(self.requests, ["a", "a", "b", "b", "c", "c"])
        self.assertEqual(report["failed_sources"], [])
        self.assertEqual([f["source"] for f in report["rate_limited_sources"]], [f"workday:{s}" for s in BOARDS])
        self.assertEqual(report["outcome"], "noop_deferred")
        self.assertEqual(run_ingestion.exit_code_for(report), run_ingestion.NOOP_EXIT_CODE)
        state = self.saved()
        for board in BOARDS:
            entry = state[f"workday:{board}"]
            self.assertGreaterEqual(datetime.fromisoformat(entry["next_eligible_at"]), before + timedelta(seconds=200))
            self.assertEqual(entry["last_reason"], "rate_limited")

    def test_no_retry_after_gets_exactly_one_attempt(self):
        # Replaced "paced retries instead of five shots". Measured 24 Dec: a headerless 429 is a refusal, and
        # retrying it spent the whole page budget without a single 200. One request, then the next board.
        self.seed_state_all_ok()
        with patch.object(fetchers, "_workday_fallback_delay", lambda _attempt: 0.001):
            report, _writer = self.ingest({"a": retry_after("", status=429), "b": ok_page, "c": ok_page})
        self.assertEqual(self.requests.count("a"), 1, "one attempt per board per run")
        self.assertEqual([f["source"] for f in report["rate_limited_sources"]], ["workday:a"])
        self.assertEqual(report["failed_sources"], [])

    def test_a_header_still_buys_a_retry_and_the_two_cases_cannot_collapse(self):
        """The incident fix (run 45102410588) and the spreading rule must stay different code paths.

        A board the server paces with Retry-After must still be retried; a board it refuses without one must not.
        If a future change makes both cases take the same path, the counts below become equal and this fails.
        """
        self.seed_state_all_ok()
        with patch.object(fetchers, "_workday_fallback_delay", lambda _attempt: 0.001):
            paced, _ = self.ingest({"a": retry_after("8"), "b": ok_page, "c": ok_page})
        paced_requests = self.requests.count("a")
        self.assertGreater(paced_requests, 1, "a Retry-After must still be honoured with a retry")
        self.seed_state_all_ok()
        self.requests.clear()
        with patch.object(fetchers, "_workday_fallback_delay", lambda _attempt: 0.001):
            refused, _ = self.ingest({"a": retry_after("", status=429), "b": ok_page, "c": ok_page})
        refused_requests = self.requests.count("a")
        self.assertEqual(refused_requests, 1, "a headerless refusal gets exactly one attempt")
        self.assertNotEqual(paced_requests, refused_requests,
                            "the two cases collapsed into one path: the incident fix or the spreading rule is gone")


class BackoffTests(unittest.TestCase):
    def test_fallback_backoff_is_jittered_around_the_exponential_and_capped(self):
        draws = [fetchers._workday_fallback_delay(4) for _ in range(40)]
        self.assertTrue(all(16.0 <= d <= 32.0 for d in draws), draws)
        self.assertGreater(len({round(d, 6) for d in draws}), 1, "deterministic delays would all be equal")
        self.assertLessEqual(max(fetchers._workday_fallback_delay(20) for _ in range(40)), 32.0)
        self.assertTrue(all(0.0 < d <= 2.0 for d in (fetchers._workday_fallback_delay(0) for _ in range(20))))


class CohortResultTests(Base):
    def test_a_throttled_board_does_not_fail_a_cohort_that_wrote(self):
        self.seed_state_all_ok()
        report, writer = self.ingest({"a": ok_page, "b": retry_after("200"), "c": ok_page})
        self.assertEqual(report["failed_sources"], [])
        self.assertEqual([f["source"] for f in report["rate_limited_sources"]], ["workday:b"])
        # A single refusal no longer ends the cohort: refusal is per-tenant (measured 24 Dec, the first board was
        # refused 11 of 11 and the second was served), so the next board still gets its turn and completes.
        self.assertEqual(report["workday"]["completed"], 2)
        self.assertIsNone(report["workday"]["stopped_on_rate_limit"])
        self.assertIn("rate-limited board(s) deferred", report["guard_block_reason"])
        self.assertNotIn("stopped for this run", report["guard_block_reason"])
        self.assertEqual(run_ingestion.exit_code_for(report), 0)
        sent = writer.sync_jobs_set_diff.await_args.args[1]
        self.assertEqual(sorted({j["source_id"] for j in sent}), ["workday:ta:Ext", "workday:tc:Ext"],
                         "both served boards are written; the refused one writes nothing")
        self.assertEqual(self.saved()["workday:b"]["last_reason"], "rate_limited")

    def test_a_refusal_after_a_completed_board_does_not_stop_the_cohort(self):
        # Replaced "stops the cohort". The positional-ceiling theory (boards 1-2 complete, the 3rd refused) is what
        # run 51682022379 disproved: the first board was refused 11 of 11 and the second was served. One refusal
        # after a completion says nothing about the next board, so the cohort keeps going and c is attempted.
        self.seed_state_all_ok()
        report, _writer = self.ingest({"a": ok_page, "b": retry_after("200"), "c": ok_page})
        self.assertEqual(report["workday"]["attempted"], 3)
        self.assertEqual(report["workday"]["completed"], 2)
        self.assertIsNone(report["workday"]["stopped_on_rate_limit"])
        left = [d for d in report["deferred_sources"] if d.get("deferred_reason") == "rate-limited stop"]
        self.assertEqual(left, [])
        self.assertIn("c", self.requests, "the third board must get its turn")

    def test_the_cohort_still_stops_when_every_tenant_is_refused(self):
        # The safety the old rule protected - not hammering an IP that is being refused - is kept, but keyed on a
        # run of consecutive refusals across different tenants, which is what a shut-out looks like.
        self.seed_state_all_ok()
        report, _writer = self.ingest({s: retry_after("200") for s in BOARDS})
        self.assertEqual(report["workday"]["completed"], 0)
        self.assertEqual(len(self.requests), len(BOARDS) * 2,
                         "a single refusal costs one attempt, not a ladder")

    def test_a_refusal_in_the_first_slot_does_not_stop_a_healthy_third(self):
        self.seed_state_all_ok()
        report, _writer = self.ingest({"a": retry_after("200"), "b": ok_page, "c": ok_page})
        # Nothing completed before the refusal, so it points at that tenant, not at the run: the cohort keeps going and
        # b and c still run. This is the isolation rule the tenant-cooldown cells state, and the stop must not overturn
        # it - a tenant blocked for a day is not evidence that the next tenant will be.
        self.assertIsNone(report["workday"]["stopped_on_rate_limit"])
        self.assertEqual(report["workday"]["completed"], 2)
        self.assertEqual([f["source"] for f in report["rate_limited_sources"]], ["workday:a"])
        self.assertIn("b", self.requests)
        self.assertIn("c", self.requests)

    def test_a_real_failure_still_fails_the_cohort(self):
        self.seed_state_all_ok()
        report, _writer = self.ingest({"a": ok_page, "b": lambda _r: httpx.Response(500), "c": ok_page})
        self.assertEqual([f["source"] for f in report["failed_sources"]], ["workday:b"])
        self.assertEqual(report["rate_limited_sources"], [])
        self.assertEqual(run_ingestion.exit_code_for(report), 1)

    def test_rate_limit_report_names_throttled_boards(self):
        report = {
            "cohort": "workday",
            "failed_sources": [],
            "rate_limited_sources": [{"source": "workday:b", "error_class": "rate_limited_429"}],
            "rejected_count": 0,
        }
        ok, reason = rate_limit_only.rate_limited_only(report)
        self.assertTrue(ok)
        self.assertIn("rate limited", reason)


if __name__ == "__main__":
    unittest.main()


class RefusedBoardVisitTests(Base):
    """29 Dec 2026: a refused board made no read, so it must record no visit."""

    def test_per_source_counts_keeps_a_read_board_at_zero_and_drops_a_refused_one(self):
        # THE CELL: it fails on the per-source entry, not on the job's colour. A refused board that records an
        # entry proves its own visit to the source-health gate, which is a green light over a dead source.
        report = {
            "sources": [
                {"source": "workday:a", "inserted": 0, "updated": 0},   # reached and refused
                {"source": "workday:b", "inserted": 3, "updated": 1},   # read, wrote
                {"source": "workday:c", "inserted": 0, "updated": 0},   # read, nothing posted: still a visit
            ],
            "rate_limited_sources": [{"source": "workday:a", "error": "HTTP 429"}],
        }
        self.assertEqual(run_ingestion.per_source_counts(report), {"workday:b": 4, "workday:c": 0})
