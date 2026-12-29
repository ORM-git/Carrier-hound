"""An absent country code must not destroy a stored one (owner, 29 Dec 2026).

The engine's update path is `PATCH /jobs?id=eq.<id>` with the row's columns. Every fetcher builds `country_code` from
what it could place and sends None when it could place nothing, and that None overwrote the code the row already held.
The rule: NULL, empty or whitespace never replaces a stored code; any code replaces it, including a different one;
nothing else about the row changes. A row whose only difference is the missing code is not written at all.

Run: python -m pytest -q scripts/scraper/test_country_code_keep.py
"""
import asyncio
import json
import unittest

import httpx

from scripts.scraper.engine import SupabaseSetDiffWriter, is_absent_country_code, keep_stored_country_code

BODY = "We are hiring a backend engineer to own the ingest pipeline and the crawler that feeds the index. " * 3
TOUCH_KEYS = {"last_seen_at", "expires_at"}

CASES = [
    ("stored code, incoming NULL: kept", "US", None, "US"),
    ("stored code, incoming empty: kept", "US", "", "US"),
    ("stored code, incoming whitespace: kept", "US", "  ", "US"),
    ("stored code, incoming different code: replaced", "US", "GB", "GB"),
    ("stored NULL, incoming code: filled", None, "IN", "IN"),
    ("stored NULL, incoming NULL: stays NULL", None, None, None),
]


def _row(**over):
    row = {
        "source_type": "greenhouse", "source_id": "greenhouse:acme", "source_priority": 1, "source_job_id": "acme-1",
        "company": "Acme", "title": "Backend Engineer", "location": "Austin, TX", "country": "",
        "country_code": "US", "remote": False, "is_remote": False, "remote_scope": "onsite", "job_type": "full-time",
        "role_category": "SDE", "status": "active", "is_active": True, "verified": False,
        "apply_url": "https://example.test/apply", "source": "greenhouse", "dedupe_hash": "hash",
        "source_url": "https://example.test/job", "canonical_domain": "acme.test",
        "description": BODY, "skills": [], "top_keywords": [],
    }
    row.update(over)
    return row


def _sync(existing: dict, incoming: dict) -> list[dict]:
    """Run the real writer against a stub PostgREST; return every PATCH body sent for row-1."""
    patches: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and "/jobs" in request.url.path:
            return httpx.Response(200, json=[existing])
        if request.method == "PATCH" and "/jobs" in request.url.path:
            row_id = request.url.params.get("id", "").removeprefix("eq.")
            patches.append(json.loads(request.content))
            return httpx.Response(200, json=[{"id": row_id}])
        raise AssertionError(f"Unexpected request: {request.method} {request.url}")

    async def run():
        writer = SupabaseSetDiffWriter("https://unit-test-project.supabase.co", "fake-key")
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await writer.sync_jobs_set_diff(client, [incoming], {})

    result = asyncio.run(run())
    assert not result["persistence_failed"], result
    return patches


def _content_patches(patches: list[dict]) -> list[dict]:
    """The update PATCH, not the last_seen_at heartbeat an unchanged row gets."""
    return [p for p in patches if not set(p) <= TOUCH_KEYS]


class TheRule(unittest.TestCase):
    def test_absent_means_none_empty_or_whitespace(self) -> None:
        for v in (None, "", " ", "\t\n"):
            self.assertTrue(is_absent_country_code(v), repr(v))
        for v in ("US", "XX", " in "):
            self.assertFalse(is_absent_country_code(v), repr(v))

    def test_each_case(self) -> None:
        for name, stored, incoming, expected in CASES:
            job = {"country_code": incoming, "title": "x"}
            keep_stored_country_code(job, {"country_code": stored})
            self.assertEqual(job["country_code"] or None, expected, name)
            self.assertEqual(job["title"], "x", name)

    def test_no_key_is_added(self) -> None:
        job = {"title": "x"}
        keep_stored_country_code(job, {"country_code": "US"})
        self.assertEqual(job, {"title": "x"})


class ThePatchWrite(unittest.TestCase):
    """scripts/scraper/engine.py: the PATCH /jobs?id=eq.<id> in sync_jobs_set_diff."""

    def _existing(self, code):
        return {**_row(country_code=code), "id": "row-1", "last_seen_at": "2026-12-01T00:00:00+00:00"}

    def test_a_kept_code_alone_causes_no_write(self) -> None:
        for incoming in (None, "", "  "):
            with self.subTest(incoming=incoming):
                patches = _sync(self._existing("US"), {**_row(country_code=incoming), "last_seen_at": "2026-12-29T00:00:00+00:00"})
                self.assertEqual(_content_patches(patches), [], "only the heartbeat: nothing about the row changed")

    def test_each_case_beside_a_real_change(self) -> None:
        # A real change (the title) rides beside every code, so the row is written and the code it carries is visible.
        for name, stored, incoming, expected in CASES:
            with self.subTest(name):
                patches = _content_patches(_sync(
                    self._existing(stored),
                    {**_row(country_code=incoming, title="Senior Backend Engineer"), "last_seen_at": "2026-12-29T00:00:00+00:00"},
                ))
                self.assertEqual(len(patches), 1, "the title change is written")
                self.assertEqual(patches[0].get("title", "Senior Backend Engineer"), "Senior Backend Engineer")
                sent = patches[0].get("country_code", stored)  # a column the diff-writes mode leaves out keeps its value
                self.assertEqual(sent or None, expected, name)


if __name__ == "__main__":
    unittest.main()
