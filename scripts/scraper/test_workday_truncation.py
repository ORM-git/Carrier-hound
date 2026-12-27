"""A board stopped by the page cap is a coverage cut, never a completion.

Measured 12 Dec 2026: every completed Workday board in a run fetched exactly 40 postings with
`pagination_complete: false` and was reported `ok` - genpact 40 of 1,936, heidelberg 40 of 78,
extremenetworks 40 of 87. The summary said "74 selected / 3 attempted / 2 completed", which reads as
"two boards finished". They had not: 97.9 percent of genpact had never been seen.

These tests pin the state, the summary line that carries the board's own total, and the guard that stops a
truncated board counting toward a healthy run.
"""

from __future__ import annotations

import asyncio
import json
import os
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from scripts.scraper import fetchers, ingest_report, rate_limiter
from scripts.scraper.test_workday_isolation import SEEDS

SEED = SEEDS["layer2_enterprise_json"]["workday_cxs"][0]
HOST = "ta.wd5.myworkdayjobs.com"


def posting(n: int) -> dict:
    return {"title": f"Role {n}", "externalPath": f"/job/Role-{n}_R{n}", "locationsText": "Remote",
            "bulletFields": [f"R{n}"]}


def page(count: int, total: int) -> httpx.Response:
    return httpx.Response(200, json={"total": total, "jobPostings": [posting(i) for i in range(count)]})


def fetch(responses: list[httpx.Response], max_pages: int = 2):
    """Run one board fetch against a mocked transport and return (metrics, jobs)."""
    metrics = fetchers.new_workday_metrics()
    queue = list(responses)

    def handler(request):
        # The fetcher now also asks for a posting's body (GET .../job/..., capped at 15 per board per run).
        # A detail is not a page: answering it from the page queue would shorten the board, and the pagination
        # assertions below would then be measuring the detail cap instead of the page-through they were
        # written for. So details answer themselves and every queued response stays a page.
        if "/job/" in str(request.url):
            return httpx.Response(200, json={"jobPostingInfo": {"jobDescription": "<p>Body</p>"}})
        if not queue:
            # An exhausted mock used to answer page(0, 0), and a total of 0 completes a board through the total
            # branch: a test could then pass without ever reaching the branch it was written for. Ask for a page
            # this test did not supply and the test says so.
            raise AssertionError("the board asked for a page this test did not supply")
        return queue.pop(0)

    async def run():
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as client:
            return await fetchers.fetch_workday_cxs(
                client, rate_limiter.PerHostRateLimiter(1000.0, 1000.0), SEED,
                max_pages=max_pages, polite_delay=0.0, metrics=metrics)

    with patch.dict(os.environ, {"WORKDAY_TENANT_SPACING_SECONDS": "0",
                                 "WORKDAY_ALLOW_SHORT_SPACING_FOR_TESTS": "1"}), \
            patch.object(fetchers.asyncio, "sleep", AsyncMock()):
        jobs = asyncio.run(run())
    return metrics, jobs


class PageCapIsACoverageCut(unittest.TestCase):
    def test_a_full_second_page_with_a_stated_total_is_truncated(self):
        metrics, jobs = fetch([page(20, 78), page(20, 78)], max_pages=2)
        self.assertEqual(len(jobs), 40, "both pages are written: truncation withholds nothing it fetched")
        self.assertFalse(metrics["pagination_complete"])
        self.assertTrue(metrics["truncated"], "a cap that stopped a board with postings left is not a completion")
        self.assertEqual(metrics["source_total"], 78)
        self.assertIn("78", metrics["truncated_reason"])
        self.assertIn("page budget 2", metrics["truncated_reason"])

    def test_a_short_page_completes_and_is_not_truncated(self):
        metrics, jobs = fetch([page(20, 25), page(5, 25)], max_pages=2)
        self.assertEqual(len(jobs), 25)
        self.assertTrue(metrics["pagination_complete"])
        self.assertFalse(metrics["truncated"])
        self.assertIsNone(metrics["truncated_reason"])

    def test_an_unstated_total_is_truncated_with_the_reason_saying_so(self):
        metrics, _jobs = fetch([page(20, 0), page(20, 0)], max_pages=2)
        self.assertTrue(metrics["truncated"])
        self.assertIn("total was not stated", metrics["truncated_reason"])


class ResumablePageThrough(unittest.TestCase):
    """A board pages to its real total across runs, resuming where the last written page ended.

    Measured 12 Dec 2026: 28 workday boards hold more than 40 active jobs and the corpus is short by at least
    9,339 postings. A per-run page budget alone would freeze a big board at the same offset forever, so the
    offset is persisted and the board resumes.
    """

    def test_a_run_resumes_at_the_stored_offset(self):
        seen = {}

        def handler(request):
            seen.setdefault("body", json.loads(request.content.decode()))  # the first request only
            return page(20, 100)

        metrics = fetchers.new_workday_metrics()

        async def run():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await fetchers.fetch_workday_cxs(
                    client, rate_limiter.PerHostRateLimiter(1000.0, 1000.0), SEED,
                    max_pages=2, polite_delay=0.0, metrics=metrics, start_offset=40)

        with patch.dict(os.environ, {"WORKDAY_TENANT_SPACING_SECONDS": "0",
                                     "WORKDAY_ALLOW_SHORT_SPACING_FOR_TESTS": "1"}), \
                patch.object(fetchers.asyncio, "sleep", AsyncMock()):
            asyncio.run(run())

        self.assertEqual(seen["body"]["offset"], 40, "the first request must ask for the stored offset, not the top")
        self.assertEqual(metrics["start_offset"], 40)
        self.assertEqual(metrics["next_offset"], 80, "two pages of 20 from offset 40 end at 80")
        self.assertTrue(metrics["truncated"], "the budget stopped it short of the board's total")

    def test_a_total_at_the_cap_is_at_least_not_a_finish(self):
        # nvidia and walmart both report exactly 2000 and both are larger than that. Trusting the number ends the
        # board at 2,000 postings and calls it complete, so this walks past 2,000 - 101 full pages, then a short one -
        # and requires the end to come from the short page rather than from the stated total.
        responses = [page(20, 2000)] * 101 + [page(7, 2000)]
        metrics, jobs = fetch(responses, max_pages=200)
        self.assertEqual(len(jobs), 2027, "101 full pages plus a short one is 2,027 postings")
        self.assertGreater(len(jobs), 2000, "the stated 2,000 must not end the board")
        self.assertEqual(metrics["pages_done"], 102, "the 102nd page is the short one; stopping at 100 means the total ended it")
        self.assertEqual(metrics["next_offset"], 2027)
        self.assertTrue(metrics["pagination_complete"])
        self.assertFalse(metrics["truncated"])
        self.assertEqual(metrics["source_total"], 2000)

    def test_a_short_page_ends_the_board_whatever_the_total_says(self):
        metrics, jobs = fetch([page(20, 2000), page(3, 2000)], max_pages=5)
        self.assertEqual(len(jobs), 23)
        self.assertTrue(metrics["pagination_complete"])
        self.assertFalse(metrics["truncated"])


class OffsetState(unittest.TestCase):
    def test_a_completed_board_starts_over_and_an_incomplete_one_resumes(self):
        from scripts.scraper import workday_schedule
        boards: dict = {}
        workday_schedule.record_progress(boards, "workday:a", next_offset=120, complete=False, total=2000)
        self.assertEqual(workday_schedule.board_offset(boards, "workday:a"), 120)
        workday_schedule.record_progress(boards, "workday:a", next_offset=2000, complete=True, total=2000)
        self.assertEqual(workday_schedule.board_offset(boards, "workday:a"), 0, "a finished board starts again next time")

    def test_an_unknown_or_corrupt_offset_resumes_from_the_top(self):
        from scripts.scraper import workday_schedule
        self.assertEqual(workday_schedule.board_offset({}, "workday:x"), 0)
        self.assertEqual(workday_schedule.board_offset({"workday:x": {"offset": "nonsense"}}, "workday:x"), 0)
        self.assertEqual(workday_schedule.board_offset({"workday:x": {"offset": -5}}, "workday:x"), 0)


def report(**over):
    s = {
        "cohort": "workday", "status": "warning", "exit_code": 0, "dry_run": False,
        "selected_sources": [], "completed_sources": [], "failed_sources": [], "fetched": 80, "deduped": 80,
        "validated": 80, "workday": {
            "selected": 74, "attempted": 3, "completed": 0, "failed": 1, "truncated": 2, "deferred": 71,
            "state_status": "ok", "request_cap": 66,
            "truncated_boards": [
                {"source": "workday:genpact", "fetched": 40, "source_total": 1936},
                {"source": "workday:heidelberg", "fetched": 40, "source_total": 78},
            ],
        },
        "workday_totals": None,
        "confirmed_writes": {"inserted": 0, "updated": 0, "unchanged": 0, "expired": 0},
        "persistence_failed": False,
        "guard_block_reason": "workday_truncated: 2 board(s) stopped at the page cap with postings unseen",
        "workday_boards": [], "per_source": [], "logo_enqueue": {},
    }
    s.update(over)
    return s


class SummaryStatesTheCut(unittest.TestCase):
    def test_truncated_is_counted_in_the_same_line_as_completed_and_failed(self):
        text = ingest_report.render_cohort(report())
        self.assertIn("| workday selected / attempted / completed / failed / truncated / deferred | "
                      "74 / 3 / 0 / 1 / 2 / 71 |", text)

    def test_the_line_carries_each_board_own_total(self):
        text = ingest_report.render_cohort(report())
        self.assertIn("workday:genpact 40 of 1936", text)
        self.assertIn("workday:heidelberg 40 of 78", text)

    def test_no_truncation_reads_zero_not_blank(self):
        r = report()
        r["workday"] = {**r["workday"], "truncated": 0, "truncated_boards": []}
        text = ingest_report.render_cohort(r)
        self.assertIn("workday truncated (page cap; postings beyond it were not read) | 0 |", text)


if __name__ == "__main__":
    unittest.main()
