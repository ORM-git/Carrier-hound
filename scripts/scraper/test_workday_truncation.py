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

    def handler(_request):
        return queue.pop(0) if queue else page(0, 0)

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
        self.assertIn("page cap 2", metrics["truncated_reason"])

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
