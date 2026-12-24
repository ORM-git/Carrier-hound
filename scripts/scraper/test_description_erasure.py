"""A run that did not fetch a body must not write one.

The Python ingest builds every job row with `description`, `skills` and `top_keywords` present, and an adapter that
could not read a posting body puts an empty string there. On the update path the engine sends the row's keys, so an
empty body is a write: the stored description is replaced by "", and `skills` and `top_keywords` are emptied with it.
The stored text is data we paid a fetch for, and nothing downstream can tell the difference between a posting that has
no body and a body that was erased.

One cell per writer that can reach this state, because the same rule has to hold on each of them:

  * the engine's update path, which is where the empty string becomes a write;
  * `build_normalized_job`, which is where every adapter's "no body" becomes an empty string;
  * SmartRecruiters, which fetches detail for a rotating window of postings and writes the rest with no body;
  * Microsoft, which writes no body when its detail fetch fails;
  * Workday, which has no body at all for a posting outside its detail window.

Run: python -m pytest -q scripts/scraper/test_description_erasure.py
"""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

from scripts.scraper.engine import SupabaseSetDiffWriter, should_replace_stored_body
from scripts.scraper.fetchers import (
    build_normalized_job,
    fetch_microsoft_jobs,
    fetch_smartrecruiters,
    fetch_workday_cxs,
)

BODY_COLUMNS = ("description", "skills", "top_keywords")
STORED_BODY = (
    "We are looking for a backend engineer to own the ingest pipeline. You will work on Postgres, "
    "queueing, and the crawler that feeds the search index. " * 4
)

SEED = {"name": "Acme", "slug": "acme", "token": "acme"}


def _base_row(**over):
    row = {
        "source_type": "greenhouse", "source_id": "greenhouse:acme", "source_priority": 1,
        "company": "Acme", "company_slug": "acme", "title": "Backend Engineer", "location": "Remote",
        "country": "United States", "country_code": "US", "remote": True, "is_remote": True,
        "remote_scope": "remote", "job_type": "full-time", "category": "engineering",
        "role_category": "SDE", "status": "active", "is_active": True, "verified": False,
        "apply_url": "https://example.test/apply", "source": "greenhouse",
        "dedupe_hash": "hash", "source_url": "https://example.test/job", "canonical_domain": "acme.test",
        "source_job_id": "acme-1",
    }
    row.update(over)
    return row


class EngineUpdatePath(unittest.TestCase):
    def test_a_reingest_with_no_body_writes_no_body_columns(self) -> None:
        """The reproduction: a stored 500+ character body, a re-ingest that fetched nothing, and a PATCH that must
        not name description, skills or top_keywords at all."""
        existing = {
            **_base_row(), "id": "row-1", "description": STORED_BODY,
            "skills": ["Python", "Postgres"], "top_keywords": ["Python", "Postgres"],
            "last_seen_at": "2026-12-01T00:00:00+00:00",
        }
        # What an adapter that read no body hands the engine: the three keys present and empty.
        incoming = {**_base_row(), "description": "", "skills": [], "top_keywords": [],
                    "last_seen_at": "2026-12-24T00:00:00+00:00"}
        patches: dict[str, dict] = {}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "GET" and "/jobs" in request.url.path:
                return httpx.Response(200, json=[existing])
            if request.method == "PATCH" and "/jobs" in request.url.path:
                row_id = request.url.params.get("id", "").removeprefix("eq.")
                patches[row_id] = json.loads(request.content)
                return httpx.Response(200, json=[{"id": row_id}])
            raise AssertionError(f"Unexpected request: {request.method} {request.url}")

        async def run():
            writer = SupabaseSetDiffWriter("https://unit-test-project.supabase.co", "fake-key")
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await writer.sync_jobs_set_diff(client, [incoming], {})

        result = asyncio.run(run())
        self.assertFalse(result["persistence_failed"])
        self.assertIn("row-1", patches, "the row was seen and written")
        for column in BODY_COLUMNS:
            self.assertNotIn(
                column, patches["row-1"],
                f"a re-ingest that fetched no body must not send {column}: sending it erases the stored value",
            )


class StubBody(unittest.TestCase):
    """A shorter body is the empty case one size up (24 Dec 2026).

    The empty guard landed this morning as 19fc8275e and closed the case where a run fetched nothing. A run that
    fetches a teaser, a summary or a listing-page stub writes a body that is short but not empty, and it replaced the
    stored one just as completely. The TS lane has refused that since 21 Dec; these cells pin the same rule on the
    Python writer, and the empty case stays here as a regression cell so a refactor cannot quietly undo 19fc8275e.
    """

    def test_the_rule_itself(self) -> None:
        # Stored first, incoming second, True means write - the same order and polarity as the TS lane's
        # shouldReplaceStoredBody, so a reader moving between the two lanes cannot swap them.
        # empty cases - the 19fc8275e regression cells
        for empty in (None, "", "   ", "\n\t "):
            self.assertFalse(should_replace_stored_body(STORED_BODY, empty), f"{empty!r} must not be written over a body")
        # an identical body is not a write: with INGEST_DIFF_WRITES off (the default) it would otherwise be written
        # on every visit that touches the row - the 48 GB of WAL the TS lane measured for bytes already stored
        self.assertFalse(should_replace_stored_body(STORED_BODY, STORED_BODY), "an identical body is not a write")
        self.assertFalse(should_replace_stored_body("  " + STORED_BODY + "  ", STORED_BODY), "whitespace is not a change")
        # a stub is dropped, a fuller body is written
        self.assertFalse(should_replace_stored_body(STORED_BODY, STORED_BODY[:40]), "a shorter body must not be written")
        self.assertTrue(should_replace_stored_body(STORED_BODY, STORED_BODY + " And a closing line."), "a longer body is written")
        # equal length with different text is a write: same length is not the same text
        self.assertTrue(should_replace_stored_body(STORED_BODY, "x" * len(STORED_BODY.strip())))
        # nothing stored: any body is an improvement
        for stored in (None, "", "   "):
            self.assertTrue(should_replace_stored_body(stored, "A body."), "an empty store must accept the first body")

    def _patch_for(self, incoming_row: dict) -> dict:
        existing = {
            **_base_row(), "id": "row-1", "description": STORED_BODY,
            "skills": ["Python"], "top_keywords": ["Python"],
            "last_seen_at": "2026-12-01T00:00:00+00:00",
        }
        patches: dict[str, dict] = {}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "GET" and "/jobs" in request.url.path:
                return httpx.Response(200, json=[existing])
            if request.method == "PATCH" and "/jobs" in request.url.path:
                row_id = request.url.params.get("id", "").removeprefix("eq.")
                patches[row_id] = json.loads(request.content)
                return httpx.Response(200, json=[{"id": row_id}])
            raise AssertionError(f"Unexpected request: {request.method} {request.url}")

        async def run():
            writer = SupabaseSetDiffWriter("https://unit-test-project.supabase.co", "fake-key")
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await writer.sync_jobs_set_diff(client, [incoming_row], {})

        asyncio.run(run())
        return patches.get("row-1", {})

    def test_a_stub_body_is_not_written_over_a_stored_one(self) -> None:
        incoming = {**_base_row(), "title": "Backend Engineer II", "description": STORED_BODY[:40],
                    "skills": ["Python"], "top_keywords": ["Python"],
                    "last_seen_at": "2026-12-24T00:00:00+00:00"}
        patch_row = self._patch_for(incoming)
        self.assertIn("title", patch_row, "the rest of the row still updates")
        for column in BODY_COLUMNS:
            self.assertNotIn(column, patch_row, f"a stub must not send {column}")

    def test_a_longer_body_is_written(self) -> None:
        longer = STORED_BODY + " This posting also covers the description pipeline and its tests."
        incoming = {**_base_row(), "description": longer, "skills": ["Python", "Go"], "top_keywords": ["Python"],
                    "last_seen_at": "2026-12-24T00:00:00+00:00"}
        patch_row = self._patch_for(incoming)
        self.assertEqual(patch_row.get("description"), longer, "a fuller body must be written")

    def test_an_identical_body_is_not_written_when_diff_writes_are_off(self) -> None:
        """The WAL clause. INGEST_DIFF_WRITES is off by default, so without this rule every visit re-writes the full
        body it already has - 48 GB of WAL in thirteen days on the TS lane for the same mistake."""
        incoming = {**_base_row(), "title": "Backend Engineer II", "description": STORED_BODY,
                    "skills": ["Python"], "top_keywords": ["Python"],
                    "last_seen_at": "2026-12-24T00:00:00+00:00"}
        patch_row = self._patch_for(incoming)
        self.assertIn("title", patch_row, "the rest of the row still updates")
        for column in BODY_COLUMNS:
            self.assertNotIn(column, patch_row, f"an identical body must not send {column}")

    def test_a_row_with_no_stored_body_accepts_the_first_one(self) -> None:
        existing_without_body = None  # the store is empty; _patch_for's handler is replaced below
        incoming = {**_base_row(), "description": "A short but real body.", "skills": ["Python"],
                    "top_keywords": ["Python"], "last_seen_at": "2026-12-24T00:00:00+00:00"}
        patches: dict[str, dict] = {}
        stored = {**_base_row(), "id": "row-1", "last_seen_at": "2026-12-01T00:00:00+00:00"}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "GET" and "/jobs" in request.url.path:
                return httpx.Response(200, json=[stored])
            if request.method == "PATCH" and "/jobs" in request.url.path:
                row_id = request.url.params.get("id", "").removeprefix("eq.")
                patches[row_id] = json.loads(request.content)
                return httpx.Response(200, json=[{"id": row_id}])
            raise AssertionError(f"Unexpected request: {request.method} {request.url}")

        async def run():
            writer = SupabaseSetDiffWriter("https://unit-test-project.supabase.co", "fake-key")
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await writer.sync_jobs_set_diff(client, [incoming], {})

        asyncio.run(run())
        self.assertEqual(patches.get("row-1", {}).get("description"), "A short but real body.",
                         "an empty store must take the body it is given, however short")


class NormalizedJob(unittest.TestCase):
    def test_no_body_omits_the_three_keys_rather_than_emptying_them(self) -> None:
        job = build_normalized_job(
            seed=SEED, source="smartrecruiters", source_type="smartrecruiters",
            source_id="smartrecruiters:acme", source_job_id="acme:1",
            title="Backend Engineer", location="Berlin, DE",
            apply_url="https://jobs.smartrecruiters.com/acme/1",
            description_raw=None, description_fallback=False,
        )
        for column in BODY_COLUMNS:
            self.assertNotIn(column, job, f"no body was fetched, so {column} is not part of this row")

    def test_a_fetched_body_still_carries_its_skills(self) -> None:
        job = build_normalized_job(
            seed=SEED, source="smartrecruiters", source_type="smartrecruiters",
            source_id="smartrecruiters:acme", source_job_id="acme:1",
            title="Backend Engineer", location="Berlin, DE",
            apply_url="https://jobs.smartrecruiters.com/acme/1",
            description_raw="<p>Python, Postgres, Kubernetes, Terraform, Go, Rust.</p>",
            description_fallback=False,
        )
        self.assertIn("Python", job["description"])
        self.assertTrue(job["skills"], "a body was fetched, so its skills are written")
        self.assertTrue(job["top_keywords"])


class SmartRecruitersPath(unittest.TestCase):
    def test_a_posting_outside_the_detail_window_carries_no_body_keys(self) -> None:
        postings = [
            {"id": f"p{i}", "name": f"Engineer {i}", "location": {"city": "Berlin", "country": "de"}}
            for i in range(30)
        ]

        async def fake_request(client, limiter, method, url, **kwargs):
            resp = MagicMock()
            if url.endswith("/postings"):
                resp.json.return_value = {"content": postings}
                return resp
            raise RuntimeError("detail fetch failed")

        with patch("scripts.scraper.fetchers.request_with_backoff", AsyncMock(side_effect=fake_request)), \
             patch("scripts.scraper.fetchers.detail_window_start", lambda total, cap=None: 0):
            jobs = asyncio.run(fetch_smartrecruiters(MagicMock(), MagicMock(), SEED))

        self.assertEqual(len(jobs), 30)
        # The cap is 25 and the window starts at 0, so postings 25-29 are outside it: no detail was fetched.
        for job in jobs[25:]:
            for column in BODY_COLUMNS:
                self.assertNotIn(column, job, f"{job['source_job_id']}: outside the detail window, so no {column}")


class MicrosoftPath(unittest.TestCase):
    def test_a_failed_detail_fetch_carries_no_body_keys(self) -> None:
        payload = {"data": {"positions": [
            {"atsJobId": "123", "name": "Software Engineer", "locations": ["Redmond, WA, USA"],
             "positionUrl": "/careers/job/123"},
        ]}}

        async def fake_request(client, limiter, method, url, **kwargs):
            resp = MagicMock()
            if "pcsx/search" in url:
                resp.json.return_value = payload
                return resp
            raise RuntimeError("detail fetch failed")

        with patch("scripts.scraper.fetchers.request_with_backoff", AsyncMock(side_effect=fake_request)):
            jobs = asyncio.run(fetch_microsoft_jobs(MagicMock(), MagicMock(), {"name": "Microsoft", "slug": "microsoft"}, max_pages=1))

        self.assertEqual(len(jobs), 1)
        for column in BODY_COLUMNS:
            self.assertNotIn(column, jobs[0], f"the detail fetch failed, so no {column} is written")


class WorkdayPath(unittest.TestCase):
    def test_a_posting_outside_the_detail_window_carries_no_body_keys(self) -> None:
        payload = {"total": 20, "jobPostings": [
            {"title": f"Engineer {i}", "externalPath": f"/job/Remote/Engineer-{i}_R{i}",
             "locationsText": "Remote", "bulletFields": ["R%03d" % i]}
            for i in range(20)
        ]}

        async def fake_request(client, limiter, method, url, **kwargs):
            resp = MagicMock()
            if "/jobs" in url and "wday/cxs" in url and method == "POST":
                resp.json.return_value = payload
                return resp
            raise RuntimeError("detail fetch failed")

        seed = {
            "name": "Broadridge", "slug": "broadridge", "token": "broadridge",
            "tenant": "broadridge", "site": "careers", "wd_cluster": "wd1",
            "url": "https://broadridge.wd1.myworkdayjobs.com/wday/cxs/broadridge/careers/jobs",
        }
        with patch("scripts.scraper.fetchers.request_with_backoff", AsyncMock(side_effect=fake_request)), \
             patch("scripts.scraper.fetchers.detail_window_start", lambda total, cap=None: 0), \
             patch("scripts.scraper.fetchers.get_workday_tenant_spacing_seconds", lambda: 0.0):
            limiter = MagicMock()
            limiter.acquire = AsyncMock(return_value=None)
            board_resp = MagicMock()
            board_resp.status_code = 200
            board_resp.headers = {}
            board_resp.json.return_value = payload
            board_resp.text = ""
            client = MagicMock()
            client.post = AsyncMock(return_value=board_resp)
            client.get = AsyncMock(side_effect=RuntimeError("detail fetch failed"))
            jobs = asyncio.run(fetch_workday_cxs(client, limiter, seed, max_pages=1, polite_delay=0.0))

        self.assertTrue(jobs, "the board returned postings")
        outside = [j for j in jobs if j["source_job_id"].endswith(tuple(f"R{i:03d}" for i in range(15, 20)))]
        self.assertTrue(outside, "postings 15-19 are outside the detail window")
        for job in outside:
            for column in BODY_COLUMNS:
                self.assertNotIn(column, job, f"{job['source_job_id']}: outside the detail window, so no {column}")


if __name__ == "__main__":
    unittest.main()
