"""The Python half of the cross-lane board claims.

The behaviour that matters is what happens when the claim call says no, or cannot answer: a board held by the other
lane is skipped, and a claim call that fails lets the run proceed rather than stopping the crawl. Both are decided in
this module, so both are pinned here.
"""
import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock

from scripts.scraper.source_claims import (
    CLAIMS_DEGRADED_JOB_TYPE,
    claim_boards,
    claims_enabled,
    record_degraded,
    release_boards,
)

BASE = "https://unit-test-project.supabase.co"
KEY = "fake-key"


def _client(status=200, body=None, raises=None):
    client = MagicMock()
    if raises is not None:
        client.post = AsyncMock(side_effect=raises)
    else:
        resp = MagicMock()
        resp.status_code = status
        resp.json.return_value = body
        client.post = AsyncMock(return_value=resp)
    return client


class ClaimBoards(unittest.TestCase):
    def test_only_the_returned_boards_are_claimed(self) -> None:
        client = _client(body=["greenhouse:stripe"])
        claimed, degraded = asyncio.run(
            claim_boards(client, BASE, KEY, ["greenhouse:stripe", "greenhouse:airbnb"], "python-1")
        )
        self.assertEqual(claimed, {"greenhouse:stripe"})
        self.assertFalse(degraded, "a board held by the other lane is not a degradation, it is the guard working")
        body = client.post.call_args.kwargs["json"]
        self.assertEqual(body["p_lane"], "python")
        self.assertEqual(body["p_run"], "python-1")
        self.assertEqual(sorted(body["p_sources"]), ["greenhouse:airbnb", "greenhouse:stripe"])

    def test_a_failed_call_lets_the_run_proceed(self) -> None:
        client = _client(raises=RuntimeError("connection reset"))
        claimed, degraded = asyncio.run(claim_boards(client, BASE, KEY, ["greenhouse:stripe"], "python-1"))
        self.assertEqual(claimed, {"greenhouse:stripe"}, "fail open: the board is fetched as it was before claims")
        self.assertTrue(degraded, "and the run says so")

    def test_an_error_status_lets_the_run_proceed(self) -> None:
        client = _client(status=503, body=None)
        claimed, degraded = asyncio.run(claim_boards(client, BASE, KEY, ["greenhouse:figma"], "python-1"))
        self.assertEqual(claimed, {"greenhouse:figma"})
        self.assertTrue(degraded)

    def test_a_non_list_body_is_not_read_as_an_empty_claim_set(self) -> None:
        """An unexpected shape must not silently mean "every board is held by somebody else"."""
        client = _client(body={"message": "ok"})
        claimed, degraded = asyncio.run(claim_boards(client, BASE, KEY, ["greenhouse:figma"], "python-1"))
        self.assertEqual(claimed, {"greenhouse:figma"})
        self.assertTrue(degraded)

    def test_blank_and_duplicate_ids_are_dropped(self) -> None:
        client = _client(body=["greenhouse:stripe"])
        asyncio.run(claim_boards(client, BASE, KEY, ["greenhouse:stripe", "greenhouse:stripe", "", "  "], "python-1"))
        self.assertEqual(client.post.call_args.kwargs["json"]["p_sources"], ["greenhouse:stripe"])


class ReleaseBoards(unittest.TestCase):
    def test_the_released_count_is_returned(self) -> None:
        client = _client(body=2)
        self.assertEqual(asyncio.run(release_boards(client, BASE, KEY, ["a:b", "c:d"], "python-1")), 2)

    def test_a_failed_release_does_not_raise(self) -> None:
        client = _client(raises=RuntimeError("boom"))
        self.assertEqual(asyncio.run(release_boards(client, BASE, KEY, ["a:b"], "python-1")), 0)


class Flag(unittest.TestCase):
    def test_the_flag_is_off_by_default(self) -> None:
        self.assertFalse(claims_enabled({}))
        for on in ("1", "true", "TRUE", "yes"):
            self.assertTrue(claims_enabled({"INGEST_SOURCE_CLAIMS": on}), on)
        for off in ("0", "false", "", "no"):
            self.assertFalse(claims_enabled({"INGEST_SOURCE_CLAIMS": off}), off)


class RecordDegraded(unittest.TestCase):
    """The degradation record: a degraded claim looks like a healthy run from outside, so it has to leave a row."""

    def test_a_successful_post_writes_the_row_the_health_read_counts(self) -> None:
        client = _client(status=201, body=None)
        recorded = asyncio.run(record_degraded(client, BASE, KEY, "python-1", 105, "claim function unavailable"))
        self.assertTrue(recorded, "a landed row is reported as landed")
        url = client.post.call_args.args[0]
        self.assertTrue(url.endswith("/rest/v1/cron_run_logs"), url)
        body = client.post.call_args.kwargs["json"]
        self.assertEqual(body["job_type"], CLAIMS_DEGRADED_JOB_TYPE)
        self.assertEqual(body["status"], "failed", "a degradation is a failed row, not a success with a note")
        self.assertIn("105 board(s) fetched unclaimed", body["error_message"])
        self.assertEqual(body["metadata"], {"lane": "python", "run_id": "python-1", "boards": 105})

    def test_a_rejected_post_is_reported_not_raised(self) -> None:
        client = _client(status=403, body=None)
        recorded = asyncio.run(record_degraded(client, BASE, KEY, "python-1", 3, "boom"))
        self.assertFalse(recorded)

    def test_a_throwing_client_is_reported_not_raised(self) -> None:
        client = _client(raises=RuntimeError("network down"))
        recorded = asyncio.run(record_degraded(client, BASE, KEY, "python-1", 1, "boom"))
        self.assertFalse(recorded, "recording a degradation must never become one")


if __name__ == "__main__":
    unittest.main()
