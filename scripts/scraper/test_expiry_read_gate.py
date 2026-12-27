"""A board's rows may only be expired on a read that was PROVEN complete this cycle (22 Dec).

Expiry in run_ingestion.py is age-based: it marks every active row older than expire_stale_hours expired for one
board, and it never asks whether that posting was in this cycle's listing. `completed` in board_status_map only means
the fetch did not throw, so a board that answered with a short listing counted as completed and then had every row
older than the cutoff expired on it. The verdict that answers the real question was already computed for the
fetch-evidence row; this is the guard that reads it.

Every assertion reads the verdict the code actually computes, not a stub of it.
"""

from __future__ import annotations

import unittest

from scripts.scraper import fetch_evidence_live as live
from scripts.scraper import run_ingestion


def rep(**over):
    base = {"source": "greenhouse:acme", "source_type": "greenhouse", "status": "ok", "completed": True,
            "fetched": 40, "is_full_coverage": True, "error": None, "jobs": []}
    base.update(over)
    return base


class ExpiryReadGateTests(unittest.TestCase):
    def test_all_pages_ok_total_matches_expires(self):
        allowed, reason = run_ingestion.expiry_read_gate(
            {"completeness": {"complete": True, "reason": "all_pages_ok_total_matches"}})
        self.assertTrue(allowed)
        self.assertEqual(reason, "all_pages_ok_total_matches")

    def test_single_response_source_expires(self):
        allowed, reason = run_ingestion.expiry_read_gate(
            {"completeness": {"complete": True, "reason": "single_response_source"}})
        self.assertTrue(allowed)
        self.assertEqual(reason, "single_response_source")

    def test_capped_expires_nothing(self):
        allowed, reason = run_ingestion.expiry_read_gate({"completeness": {"complete": False, "reason": "capped"}})
        self.assertFalse(allowed)
        self.assertEqual(reason, "capped")

    def test_total_mismatch_expires_nothing(self):
        allowed, reason = run_ingestion.expiry_read_gate(
            {"completeness": {"complete": False, "reason": "total_mismatch"}})
        self.assertFalse(allowed)
        self.assertEqual(reason, "total_mismatch")

    def test_page_gap_expires_nothing(self):
        allowed, reason = run_ingestion.expiry_read_gate({"completeness": {"complete": False, "reason": "page_gap"}})
        self.assertFalse(allowed)
        self.assertEqual(reason, "page_gap")

    def test_missing_verdict_expires_nothing(self):
        # A board that reached the expiry loop without a verdict is unproven, not proven: the safe direction is to
        # leave its rows alone for one cycle.
        for board_info in ({}, {"source_id": "greenhouse:acme"}, {"completeness": None}):
            allowed, reason = run_ingestion.expiry_read_gate(board_info)
            self.assertFalse(allowed)
            self.assertEqual(reason, "no_completeness_verdict")

    def test_a_complete_flag_with_an_unproven_reason_expires_nothing(self):
        # complete is not enough on its own: only the two reasons that prove a full read may expire.
        allowed, reason = run_ingestion.expiry_read_gate(
            {"completeness": {"complete": True, "reason": "total_unknown"}})
        self.assertFalse(allowed)
        self.assertEqual(reason, "total_unknown")


class VerdictFromTheReportTests(unittest.TestCase):
    """The verdict the gate reads is the one the evidence row records, computed by the same function."""

    def test_a_partial_coverage_board_is_capped(self):
        verdict = live.board_completeness(rep(is_full_coverage=False, source_type="jobspy"))
        self.assertEqual(verdict, {"complete": False, "reason": "capped"})

    def test_a_single_response_provider_with_matching_count_is_complete(self):
        verdict = live.board_completeness(rep(source_type="ashby", fetched=12))
        self.assertEqual(verdict, {"complete": True, "reason": "single_response_source"})

    def test_a_multi_page_provider_with_an_unknown_total_is_not_complete(self):
        verdict = live.board_completeness(rep(source_type="greenhouse", fetched=40))
        self.assertEqual(verdict, {"complete": False, "reason": "total_unknown"})

    def test_a_failed_fetch_is_a_page_error(self):
        verdict = live.board_completeness(rep(status="failed", completed=False, fetched=0, error="boom"))
        self.assertEqual(verdict, {"complete": False, "reason": "page_error"})

    def test_the_evidence_row_and_the_gate_read_the_same_verdict(self):
        report = rep(source_type="ashby", fetched=7)
        row = live.build_evidence_from_report(report, T0, T1)
        self.assertEqual(row["completeness"], live.board_completeness(report))
        allowed, _ = run_ingestion.expiry_read_gate({"completeness": row["completeness"]})
        self.assertTrue(allowed)


class ExpiryReasonProbeTests(unittest.TestCase):
    def test_a_clean_read_means_the_column_exists(self):
        import asyncio

        class Client:
            async def get(self, url, params=None, headers=None):
                class R:
                    status_code = 200
                return R()

        class Writer:
            base_url = "https://example.supabase.co/rest/v1"
            headers = {}

        self.assertTrue(asyncio.run(run_ingestion.jobs_expiry_reason_supported(Client(), Writer())))

    def test_the_instant_column_is_probed_the_same_way(self):
        # expired_at is its own probe (27 Dec): a database that has the reason and not the instant must still expire,
        # and the reverse must not fail the PATCH either.
        import asyncio

        class Client:
            def __init__(self, code):
                self.code = code
                self.selects = []

            async def get(self, url, params=None, headers=None):
                self.selects.append((params or {}).get("select"))
                class R:
                    status_code = self.code
                return R()

        class Writer:
            base_url = "https://example.supabase.co/rest/v1"
            headers = {}

        yes = Client(200)
        self.assertTrue(asyncio.run(run_ingestion.jobs_expired_at_supported(yes, Writer())))
        self.assertEqual(yes.selects, ["expired_at"])
        self.assertFalse(asyncio.run(run_ingestion.jobs_expired_at_supported(Client(400), Writer())))
        # The old name still probes its own column, so a caller cannot get one by asking for the other.
        reason = Client(200)
        self.assertTrue(asyncio.run(run_ingestion.jobs_expiry_reason_supported(reason, Writer())))
        self.assertEqual(reason.selects, ["expiry_reason"])

    def test_a_rejected_column_means_it_does_not(self):
        import asyncio

        class Client:
            async def get(self, url, params=None, headers=None):
                class R:
                    status_code = 400
                return R()

        class Writer:
            base_url = "https://example.supabase.co/rest/v1"
            headers = {}

        self.assertFalse(asyncio.run(run_ingestion.jobs_expiry_reason_supported(Client(), Writer())))


from datetime import datetime, timezone

T0 = datetime(2026, 12, 22, 0, 0, tzinfo=timezone.utc)
T1 = datetime(2026, 12, 22, 0, 1, tzinfo=timezone.utc)

if __name__ == "__main__":
    unittest.main()
