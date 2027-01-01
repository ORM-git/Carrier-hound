"""How the last request for a posting's own page ended (row 335).

Every detail helper caught its own failure and returned nothing, so a request that failed and a posting with no text left
the same row and the same report. And Microsoft's list carries two ids: the detail was asked for with the one readers see.
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from scripts.scraper import fetchers, ingest_report
from scripts.scraper.engine import SupabaseSetDiffWriter
from scripts.scraper.fetchers import (DESCRIPTION_FETCH_RESULT, DETAIL_WINDOW_SLOT_SECONDS, SMARTRECRUITERS_DETAIL_CAP,
                                      fetch_amazon_jobs, fetch_microsoft_jobs, fetch_smartrecruiters, in_detail_window,
                                      smartrecruiters_window_start)
from scripts.scraper.run_ingestion import description_fetch_counts


def _requests(answer):
    """request_with_backoff, answered by `answer(url)`: a dict is JSON, a str is a page, an exception is raised."""
    seen: list[str] = []

    async def request(client, limiter, method, url, **kwargs):
        seen.append(url)
        got = answer(url)
        if isinstance(got, Exception):
            raise got
        return MagicMock(json=MagicMock(return_value=got), text=got)

    return seen, patch("scripts.scraper.fetchers.request_with_backoff", AsyncMock(side_effect=request))


MS_SEED = {"name": "Microsoft", "slug": "microsoft"}


class Microsoft(unittest.TestCase):
    def _run(self, position, detail):
        seen, patched = _requests(lambda url: {"data": {"positions": [position]}} if "pcsx/search" in url else detail)
        with patched:
            jobs = asyncio.run(fetch_microsoft_jobs(MagicMock(), MagicMock(), MS_SEED, max_pages=1))
        return seen[1], jobs[0]

    def test_the_detail_is_asked_for_with_the_position_id(self) -> None:
        position = {"id": 1970393556000001, "atsJobId": "200012345", "displayJobId": "200012345", "name": "Engineer"}
        url, job = self._run(position, {"job_description": "<p>Build things.</p>"})
        self.assertIn("/jobs/1970393556000001?", url)
        # The row's own key does not move: changing it would insert every Microsoft job a second time.
        self.assertEqual(job["source_job_id"], "microsoft:200012345")
        self.assertEqual((job["description"], job[DESCRIPTION_FETCH_RESULT]), ("Build things.", "ok"))

    def test_without_a_position_id_it_asks_with_the_id_it_has(self) -> None:
        url, job = self._run({"atsJobId": "123", "name": "Engineer"}, RuntimeError("HTTP 404"))
        self.assertIn("/jobs/123?", url)
        self.assertEqual(job[DESCRIPTION_FETCH_RESULT], "failed")

    def test_a_page_with_no_text_is_not_a_failure(self) -> None:
        for answer in ({}, {"job_description": "  "}, {"job_description": None}):
            _, job = self._run({"id": 1, "name": "Engineer"}, answer)
            self.assertEqual(job[DESCRIPTION_FETCH_RESULT], "empty")
            self.assertNotIn("description", job)


class OtherSources(unittest.TestCase):
    def test_a_smartrecruiters_posting_nobody_asked_for_has_no_result(self) -> None:
        content = [{"id": f"p{i}", "name": f"Engineer {i}"} for i in range(30)]
        texts = {"p0": {"jobAd": {"sections": {"jobDescription": {"text": "Real text."}}}}, "p1": {"jobAd": {}}}
        _, patched = _requests(lambda url: {"content": content} if url.endswith("/postings")
                               else texts.get(url.rsplit("/", 1)[1], RuntimeError("HTTP 500")))
        with patched, patch("scripts.scraper.fetchers.smartrecruiters_window_start", lambda total: 0):
            jobs = asyncio.run(fetch_smartrecruiters(MagicMock(), MagicMock(), {"name": "Acme", "token": "Acme"}))
        self.assertEqual([j.get(DESCRIPTION_FETCH_RESULT) for j in jobs], ["ok", "empty"] + ["failed"] * 23 + [None] * 5)
        self.assertEqual(description_fetch_counts(jobs), {"ok": 1, "empty": 1, "failed": 23})
        self.assertIsNone(description_fetch_counts(jobs[25:]), "no request made is unknown, not zero failures")

    def test_an_amazon_page_we_could_not_read_is_a_failure_and_the_list_text_stays(self) -> None:
        item = {"id": "1", "title": "Engineer", "description_short": "Short list text."}
        for page, want in (("<div>moved</div>", "failed"), ('<div class="job-detail-body">Full text.</div>', "ok")):
            _, patched = _requests(lambda url, page=page: {"jobs": [item]} if "search.json" in url else page)
            with patched:
                job = asyncio.run(fetch_amazon_jobs(MagicMock(), MagicMock(), {"name": "Amazon", "slug": "amazon"}))[0]
            self.assertEqual(job[DESCRIPTION_FETCH_RESULT], want)
            self.assertTrue(job["description"])


class Window(unittest.TestCase):
    def _reached(self, slots) -> int:
        seen: set[int] = set()
        for slot in slots:
            with patch.object(fetchers.time, "time", lambda slot=slot: slot * DETAIL_WINDOW_SLOT_SECONDS + 1200):
                start = smartrecruiters_window_start(100)
            seen |= {i for i in range(100) if in_detail_window(i, start, 100, SMARTRECRUITERS_DETAIL_CAP)}
        return len(seen)

    def test_a_board_of_100_is_read_in_five_runs_from_any_start(self) -> None:
        for first in range(82_000, 82_400):
            self.assertEqual(self._reached(range(first, first + 5)), 100)

    def test_dropped_runs_do_not_leave_postings_unread(self) -> None:
        for every in (2, 3, 4):  # every second, third or fourth run is the only one that lands
            self.assertEqual(self._reached(range(82_000, 82_000 + 28 * every, every)), 100)

    def test_a_board_inside_the_cap_starts_at_the_top(self) -> None:
        self.assertEqual(smartrecruiters_window_start(25), 0)


class Writing(unittest.TestCase):
    def _writer(self, status=204):
        client = MagicMock()
        client.patch = AsyncMock(return_value=MagicMock(status_code=status, text='{"code":"42703","message":"no column"}'))
        return client, SupabaseSetDiffWriter("https://fixture.supabase.co", "key")

    def test_only_this_column_only_these_rows_only_when_it_differs(self) -> None:
        client, writer = self._writer()
        results = {("smartrecruiters:Acme", f"Acme:{i}"): "ok" for i in range(60)}
        results[("microsoft", 'microsoft:odd"id')] = "failed"
        self.assertIsNone(asyncio.run(writer.record_description_fetch_results(client, results)))
        calls = [c.kwargs for c in client.patch.await_args_list]
        self.assertEqual([c["json"] for c in calls], [{"description_fetch_result": r} for r in ("failed", "ok", "ok")])
        self.assertEqual(calls[0]["params"]["source_job_id"], 'in.("microsoft:odd\\"id")')
        self.assertEqual(calls[0]["params"]["or"], "(description_fetch_result.is.null,description_fetch_result.neq.failed)")
        self.assertEqual(calls[1]["params"]["source_id"], "eq.smartrecruiters:Acme")

    def test_an_error_is_returned_and_costs_no_source_its_write_budget(self) -> None:
        client, writer = self._writer(status=400)
        error = asyncio.run(writer.record_description_fetch_results(client, {("a", "1"): "ok"}))
        self.assertIn("42703", error)
        self.assertEqual(writer.failed_writes, 0)


class Report(unittest.TestCase):
    def test_failures_are_named_by_source(self) -> None:
        report = {"dry_run": False, "sources": [
            {"source": "microsoft", "description_requests": {"ok": 0, "empty": 0, "failed": 20}},
            {"source": "smartrecruiters:Acme", "description_requests": {"ok": 24, "empty": 1, "failed": 0}},
            {"source": "greenhouse:x", "description_requests": None},
        ]}
        text = ingest_report.render_cohort(ingest_report.cohort_summary(report, 0, "non-workday"))
        self.assertIn("| description requests: with text / with none / failed | 24 / 1 / 20 |", text)
        self.assertIn("| description requests failed, by source | microsoft 20 |", text)
        quiet = ingest_report.render_cohort(ingest_report.cohort_summary({"dry_run": False, "sources": []}, 0, "non-workday"))
        self.assertNotIn("description requests", quiet)


if __name__ == "__main__":
    unittest.main()
