"""Moderation-hidden rows must survive the Python ingest (QA finding on #1692).

An admin hide sets status 'hidden' and is_active false. The row builder sets is_active true and status
'active' (fetchers.py:354-355), both are writable columns (engine.py db_columns), the content fingerprint
includes both (engine.py:225-226), and any difference PATCHes by id with no moderation filter. One
python-ingest cycle therefore relives a hidden row, which makes the admin-hide feature not work in production
however correct the TypeScript side is.

Offline: every HTTP call goes to httpx.MockTransport. These tests run the real writer and the real partition
function, not a reimplementation.
"""

from __future__ import annotations

import asyncio
import json
import unittest

import httpx

from scripts.scraper import engine, fetchers
from scripts.scraper.persistence import is_moderation_hidden

FAKE_URL = "https://unit-test-project.supabase.co"
FAKE_KEY = "fake-service-role-key-for-tests-0123456789"


def incoming(n: int = 1, **over) -> dict:
    """A normalized row exactly as fetchers.build_normalized_job emits it: is_active true, status 'active'."""
    row = fetchers.build_normalized_job(
        seed={"name": "Acme", "slug": "acme"}, source="greenhouse", source_type="greenhouse",
        source_id="greenhouse:acme", source_job_id=f"g{n}", title="Software Engineer", location="Remote",
        apply_url=f"https://example.com/g/{n}", remote_eligibility="worldwide")
    row.update(over)
    return row


def existing_row(row: dict, **over) -> dict:
    """The same job as stored, moderation-hidden by an admin."""
    ex = {**row, "id": "ex-1", "title": "Old title", "status": "hidden", "is_active": False}
    ex.update(over)
    return ex


class PartitionTests(unittest.TestCase):
    def test_hidden_row_with_unchanged_content_is_never_written(self):
        row = incoming(1)
        inserts, updates, unchanged = engine.partition_set_diff([row], [existing_row(row, title=row["title"])])
        self.assertEqual((len(inserts), len(updates)), (0, 0), "a hidden row is not written back to live")
        self.assertEqual(unchanged, ["ex-1"], "its last_seen_at is still touched")

    def test_hidden_row_with_changed_content_updates_content_but_never_liveness(self):
        row = incoming(1, title="New title")
        inserts, updates, _ = engine.partition_set_diff([row], [existing_row(row)])
        self.assertEqual(len(inserts), 0)
        self.assertEqual([uid for uid, _ in updates], ["ex-1"])
        payload = updates[0][1]
        self.assertNotIn("status", payload, "the hide outranks the ingest payload")
        self.assertNotIn("is_active", payload)
        self.assertEqual(payload["title"], "New title", "the content still updates")

    def test_an_expired_row_is_not_a_hidden_row_and_keeps_its_liveness_columns(self):
        """The guard must not over-block. Only a moderation hide is stripped; an expired row (status 'expired',
        is_active false) is still the ingest's to relive, so its update carries both liveness columns.

        Without this case the predicate can be widened to `status != 'active'` and every other test stays green,
        which would hide real jobs from the feed by treating expiry as a moderation decision.
        """
        row = incoming(1, title="New title")
        expired = existing_row(row, status="expired", is_active=False)
        _, updates, _ = engine.partition_set_diff([row], [expired])
        self.assertEqual(len(updates), 1, "an expired row is updated, not skipped")
        payload = updates[0][1]
        self.assertEqual(payload.get("status"), "active", "the ingest relives an expired row")
        self.assertEqual(payload.get("is_active"), True)

    def test_a_visible_row_still_carries_liveness(self):
        row = incoming(1, title="New title")
        visible = existing_row(row, status="active", is_active=True)
        _, updates, _ = engine.partition_set_diff([row], [visible])
        self.assertEqual(len(updates), 1)
        self.assertEqual(updates[0][1].get("is_active"), True)
        self.assertEqual(updates[0][1].get("status"), "active")


class WriterPatchTests(unittest.TestCase):
    """The real writer, so the assertion is on the PATCH body that would reach PostgREST."""

    def sync(self, rows: list[dict], existing: list[dict]) -> tuple[dict, list[tuple[str, dict]]]:
        patches: list[tuple[str, dict]] = []
        self.posts: list[list[dict]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "GET":
                if request.url.params.get("apply_url"):
                    return httpx.Response(200, json=[])
                return httpx.Response(200, json=existing)
            if request.method == "POST":
                sent = json.loads(request.content)
                self.posts.append(sent)
                return httpx.Response(201, json=[{**r, "id": f"new-{i}"} for i, r in enumerate(sent)])
            if request.method == "PATCH":
                patches.append((str(request.url), json.loads(request.content)))
                if "id=in." in str(request.url):
                    return httpx.Response(200, json=[{"id": row["id"]} for row in existing])
                return httpx.Response(200, json=[{"id": existing[0]["id"]}])
            raise AssertionError(f"unexpected {request.method} {request.url}")

        async def run() -> dict:
            writer = engine.SupabaseSetDiffWriter(FAKE_URL, FAKE_KEY)
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await writer.sync_jobs_set_diff(client, rows, {})

        return asyncio.run(run()), patches

    def test_changed_hidden_row_patches_content_without_liveness_columns(self):
        row = incoming(1, title="New title")
        stats, patches = self.sync([row], [existing_row(row)])
        self.assertEqual(stats["updated"], 1)
        body = next(b for url, b in patches if "id=eq.ex-1" in url)
        self.assertNotIn("is_active", body, "this is the write that relives the row today")
        self.assertNotIn("status", body)
        self.assertEqual(body["title"], "New title")

    def test_unchanged_hidden_row_sends_only_the_last_seen_touch(self):
        row = incoming(1)
        stats, patches = self.sync([row], [existing_row(row, title=row["title"])])
        self.assertEqual(stats["updated"], 0)
        self.assertEqual([url for url, _ in patches if "id=eq.ex-1" in url], [], "no content write at all")
        touch = next(b for url, b in patches if "id=in." in url)
        self.assertEqual(set(touch), {"last_seen_at"}, "the row is touched, never relived")

    def test_inserts_are_untouched(self):
        row = incoming(1)
        stats, patches = self.sync([row], [])
        self.assertEqual(stats["inserted"], 1)
        self.assertEqual(patches, [], "no patch for a new row")
        self.assertEqual(self.posts[0][0]["is_active"], True, "insert behaviour is not part of this fix")
        self.assertEqual(self.posts[0][0]["status"], "active")


if __name__ == "__main__":
    unittest.main()
