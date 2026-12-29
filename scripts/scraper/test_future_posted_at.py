"""A posted_at in the future must not be stored verbatim.

One row in public.jobs carried posted_at 2026-12-30T00:00:00Z (id 848a1c7a, source zoho_recruit, 19 days
ahead, exactly midnight) with first_seen_at 2026-12-05T10:57:29Z. Newest-sort pins such a row to the top of
the guest feed until the date arrives, so it is a feed-ordering defect, not a label. The value came from a
date-only field stored verbatim: posted_at: normalizeDate(j.Date_Opened) in scripts/adapters/zohorecruit.ts.

Offline: every HTTP call goes to httpx.MockTransport.
"""

from __future__ import annotations

import asyncio
import json
import unittest
from datetime import datetime, timedelta, timezone

import httpx

from scripts.scraper import engine, fetchers
from scripts.scraper.persistence import sanitize_future_posted_at

FAKE_URL = "https://unit-test-project.supabase.co"
FAKE_KEY = "fake-service-role-key-for-tests-0123456789"

# Computed, not written down (29 Dec 2026). This was the literal "2026-12-30T00:00:00+00:00", which was 19 days ahead
# when the file was written and inside the one-day tolerance by the 29th - the sanitizer correctly stopped firing on it
# and two cells went red on a suite whose code was working. A hardcoded future date is a test that expires; this one
# expired at 2026-12-29T00:00:00Z, when now + FUTURE_POSTED_AT_TOLERANCE first crossed it.
FUTURE = (datetime.now(timezone.utc) + timedelta(days=19)).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()


def row(n: int = 1, **over) -> dict:
    r = fetchers.build_normalized_job(
        seed={"name": "Acme", "slug": "acme"}, source="greenhouse", source_type="greenhouse",
        source_id="greenhouse:acme", source_job_id=f"g{n}", title="Product analyst", location="Remote",
        apply_url=f"https://example.com/g/{n}", remote_eligibility="worldwide", posted_at=FUTURE)
    r.update(over)
    return r


class SanitizerTests(unittest.TestCase):
    def test_a_future_date_is_replaced_by_first_seen_not_by_now(self):
        future = datetime.now(timezone.utc) + timedelta(days=19)
        r = row(posted_at=future.isoformat(), last_seen_at="2026-12-05T10:57:29+00:00")
        out, sanitized = sanitize_future_posted_at([r])
        self.assertEqual(out[0]["posted_at"], "2026-12-05T10:57:29+00:00")
        self.assertEqual(len(sanitized), 1)
        self.assertEqual(sanitized[0]["stage"], "sanitize")

    def test_the_midnight_population_does_not_move(self):
        """~90,000 stored rows sit exactly on midnight. The guard only fires on a value ahead of the clock, so
        every past midnight date must come back byte-identical; this asserts it over the whole range that
        population covers rather than trusting the condition."""
        dates = []
        day = datetime(2022, 9, 6, tzinfo=timezone.utc)
        end = datetime(2026, 12, 11, tzinfo=timezone.utc)
        while day <= end:
            dates.append(day.isoformat())
            day += timedelta(days=17)
        rows = [row(posted_at=d) for d in dates]
        out, sanitized = sanitize_future_posted_at(rows)
        self.assertEqual(sanitized, [])
        self.assertEqual([r["posted_at"] for r in out], dates)
        self.assertGreater(len(dates), 90)

    def test_clock_skew_within_a_day_is_kept(self):
        soon = datetime.now(timezone.utc) + timedelta(hours=2)
        out, sanitized = sanitize_future_posted_at([row(posted_at=soon.isoformat())])
        self.assertEqual(sanitized, [])
        self.assertEqual(out[0]["posted_at"], soon.isoformat())

    def test_an_unparseable_date_is_left_to_the_validator(self):
        out, sanitized = sanitize_future_posted_at([row(posted_at="not a date")])
        self.assertEqual(sanitized, [])
        self.assertEqual(out[0]["posted_at"], "not a date")


class WriterTests(unittest.TestCase):
    def sync(self, rows: list[dict], existing: list[dict]) -> tuple[dict, list[tuple[str, dict]], list[list[dict]]]:
        patches: list[tuple[str, dict]] = []
        posts: list[list[dict]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "GET":
                if request.url.params.get("apply_url"):
                    return httpx.Response(200, json=[])
                return httpx.Response(200, json=existing)
            if request.method == "POST":
                sent = json.loads(request.content)
                posts.append(sent)
                return httpx.Response(201, json=[{**r, "id": f"new-{i}"} for i, r in enumerate(sent)])
            if request.method == "PATCH":
                patches.append((str(request.url), json.loads(request.content)))
                if "id=in." in str(request.url):
                    return httpx.Response(200, json=[{"id": r["id"]} for r in existing])
                return httpx.Response(200, json=[{"id": existing[0]["id"]}])
            raise AssertionError(f"unexpected {request.method} {request.url}")

        async def run() -> dict:
            writer = engine.SupabaseSetDiffWriter(FAKE_URL, FAKE_KEY)
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await writer.sync_jobs_set_diff(client, rows, {})

        return asyncio.run(run()), patches, posts

    def test_a_future_date_does_not_land_verbatim(self):
        r = row()
        stats, _, posts = self.sync([r], [])
        self.assertEqual(stats["inserted"], 1, "a date problem never loses the job")
        sent = posts[0][0]
        self.assertNotEqual(sent["posted_at"], FUTURE)
        self.assertEqual(sent["posted_at"], r["last_seen_at"], "first seen, which for a new row is this fetch")
        self.assertEqual(len(stats["posted_at_sanitized"]), 1)

    def test_a_normal_midnight_date_is_written_unchanged(self):
        midnight = "2026-12-05T00:00:00+00:00"
        stats, _, posts = self.sync([row(posted_at=midnight)], [])
        self.assertEqual(stats["inserted"], 1)
        self.assertEqual(posts[0][0]["posted_at"], midnight)
        self.assertEqual(stats["posted_at_sanitized"], [])

    def test_the_writer_runs_the_sanitizer_on_the_rows_it_is_given(self):
        """The wiring, not the outcome.

        The other cells here assert what a future date becomes; they would all still pass if the writer stopped calling
        the sanitizer and something else happened to leave the value alone. This one fails if the call is removed: the
        spy is the only way the row list reaches the sanitizer, and if `sync_jobs_set_diff` stops calling it the spy is
        never invoked and the count is zero.
        """
        calls = []
        real = engine.sanitize_future_posted_at

        def spy(jobs, *a, **kw):
            calls.append(len(jobs))
            return real(jobs, *a, **kw)

        engine.sanitize_future_posted_at = spy
        try:
            stats, _, _ = self.sync([row()], [])
        finally:
            engine.sanitize_future_posted_at = real
        self.assertEqual(calls, [1], "the writer passes every row through the sanitizer exactly once")
        self.assertEqual(len(stats["posted_at_sanitized"]), 1, "and the stat it returns is the one recorded")

    def test_an_existing_row_is_not_redated_by_a_feed_that_keeps_saying_future(self):
        """The stored date is usable, so the row keeps it: clamping to the fetch time would move it every run."""
        stored = {**row(), "id": "ex-1", "posted_at": "2026-12-05T00:00:00+00:00", "title": "Product analyst"}
        stats, patches, _ = self.sync([row()], [stored])
        self.assertEqual(stats["updated"], 0, "nothing changed, so nothing is written")
        self.assertEqual([url for url, _ in patches if "id=eq.ex-1" in url], [], "no content PATCH")
        self.assertEqual(stats["posted_at_sanitized"][0]["stage"], "sanitize")


if __name__ == "__main__":
    unittest.main()
