"""A row's posting date must never move forward on a re-ingest.

Measured live on 15 Dec (page 1 of the recommended feed, 50 rows hydrated to full rows): 22 of them carried a
posted_at LATER than their own first_seen_at, by 119-165 hours. A job we first saw seven days ago claimed it had
been posted three hours ago, because a later ingest wrote its own date over the stored one. That date feeds the
recency factor of the match score, so a re-stamped row scores as if it were brand new: recency = 100 * 0.5^(h/72),
which is 97-100 for a row hours old against 10-20 for the real age.

The rule: once we know when a job was first seen, that is a floor on its age. A source that corrects itself
BACKWARDS (a genuinely older date) is still honoured, and a row with no stored date takes the incoming one.
"""

from __future__ import annotations

import asyncio
import json
import unittest
from datetime import datetime, timedelta, timezone

import httpx

from scripts.scraper import engine, fetchers

FAKE_URL = "https://unit-test-project.supabase.co"
FAKE_KEY = "fake-service-role-key-for-tests-0123456789"


def stamp(days_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days_ago)).isoformat()


def row(posted_at: str, **over) -> dict:
    r = fetchers.build_normalized_job(
        seed={"name": "Acme", "slug": "acme"}, source="greenhouse", source_type="greenhouse",
        source_id="greenhouse:acme", source_job_id="g1", title="Product analyst", location="Remote",
        apply_url="https://example.com/g/1", remote_eligibility="worldwide", posted_at=posted_at)
    r.update(over)
    return r


class PostedAtNeverMovesForwardTests(unittest.TestCase):
    def sync(self, rows: list[dict], existing: list[dict]):
        patches: list[tuple[str, dict]] = []
        posts: list[list[dict]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "GET":
                if request.url.params.get("apply_url"):
                    return httpx.Response(200, json=[])
                # The database answers with the columns that were asked for, and no others.
                columns = request.url.params["select"].split(",")
                return httpx.Response(200, json=[{k: v for k, v in r.items() if k in columns} for r in existing])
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

    def test_a_reingest_with_a_newer_date_does_not_move_posted_at(self):
        """The stored row was posted seven days ago; this run's payload says three hours ago. The stored date stands."""
        stored_date = stamp(7)
        stored = {**row(stored_date), "id": "ex-1", "first_seen_at": stored_date}
        stats, patches, _ = self.sync([row(stamp(0.125))], [stored])
        for url, body in patches:
            if "posted_at" in body:
                self.fail(f"a re-ingest moved posted_at forward: {url} {body.get('posted_at')}")
        self.assertEqual(stats["updated"], 0, "a newer date alone is not a change")

    def test_a_source_correcting_backwards_is_honoured(self):
        """A genuinely older date is information, not noise: it moves the row down the feed, which is the safe direction."""
        stored = {**row(stamp(0.125)), "id": "ex-1", "first_seen_at": stamp(0.2)}
        stats, patches, _ = self.sync([row(stamp(7))], [stored])
        moved = [body["posted_at"] for url, body in patches if "posted_at" in body]
        self.assertEqual(len(moved), 1, f"expected one posted_at write, got {patches}")
        self.assertLess(moved[0], stored["posted_at"], "the older date must be the one written")

    def test_a_date_after_first_seen_is_never_written(self):
        """first_seen_at is a floor on the row's age, even for a row whose stored posted_at is missing."""
        stored = {**row(stamp(7)), "id": "ex-1"}
        stored.pop("posted_at")
        stored["first_seen_at"] = stamp(6)
        stats, patches, _ = self.sync([row(stamp(0.125))], [stored])
        for url, body in patches:
            if "posted_at" in body:
                self.assertLessEqual(body["posted_at"], stored["first_seen_at"],
                                     "a date later than first_seen_at was written")

    def test_a_new_row_is_not_dated_after_the_fetch_that_first_saw_it(self):
        """A board can state a day that has not come. For a new row, first seen is this fetch."""
        incoming = row(stamp(-0.5))
        _, _, posts = self.sync([incoming], [])
        self.assertEqual(posts[0][0]["posted_at"], incoming["last_seen_at"])


if __name__ == "__main__":
    unittest.main()
