"""A moderation-hidden job must survive an ingest cycle.

Until this test's fix, the row builder set is_active True and status "active" unconditionally
(scripts/scraper/fetchers.py:390), and partition_set_diff pushed the row into to_update on a content
change without looking at the stored status (scripts/scraper/engine.py:423), so a job an admin had
taken down came back live on the next scheduled run - silently, because nothing in the run reports
"this row was hidden and I brought it back".

Run: python3 -m pytest scripts/scraper/test_moderation_hidden_row.py -q
     (or: python3 scripts/scraper/test_moderation_hidden_row.py)
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.scraper.engine import partition_set_diff, strip_moderation_columns  # noqa: E402


def incoming(**overrides):
    row = {
        "id": None,
        "source": "greenhouse",
        "source_type": "greenhouse",
        "source_id": "greenhouse:acme",
        "source_job_id": "job-1",
        "company": "Acme",
        "title": "Backend Engineer",
        "location": "Bengaluru",
        "description": "Build things.",
        "apply_url": "https://example.com/jobs/1",
        "source_priority": 1,
        "last_seen_at": "2026-12-13T04:00:00+00:00",
        "is_active": True,
        "status": "active",
    }
    row.update(overrides)
    return row


def stored(**overrides):
    row = {
        "id": "11111111-1111-1111-1111-111111111111",
        "source_type": "greenhouse",
        "source_id": "greenhouse:acme",
        "source_job_id": "job-1",
        "company": "Acme",
        "title": "Backend Engineer",
        "location": "Bengaluru",
        "description": "Build things.",
        "apply_url": "https://example.com/jobs/1",
        "source_priority": 1,
        "last_seen_at": "2026-12-12T04:00:00+00:00",
        "is_active": False,
        "status": "deleted",
    }
    row.update(overrides)
    return row


class ModerationHiddenRowTest(unittest.TestCase):
    def test_hidden_row_keeps_its_liveness_when_content_changes(self):
        """The whole point: content updates, visibility does not."""
        hidden = stored()
        payload = incoming(title="Backend Engineer II", description="Build bigger things.")
        to_insert, to_update, unchanged = partition_set_diff([payload], [hidden])

        self.assertEqual(to_insert, [])
        self.assertEqual(len(to_update), 1, "a content change is still an update")
        ex_id, row = to_update[0]
        self.assertEqual(ex_id, hidden["id"])
        self.assertEqual(row["title"], "Backend Engineer II", "content is updated")
        self.assertNotIn("is_active", row, "the payload must not carry liveness for a hidden row")
        self.assertNotIn("status", row, "the payload must not carry liveness for a hidden row")
        self.assertEqual(unchanged, [])

    def test_pending_review_is_hidden_too(self):
        pending = stored(status="pending_review")
        _, to_update, _ = partition_set_diff([incoming(description="new text")], [pending])
        self.assertEqual(len(to_update), 1)
        self.assertNotIn("is_active", to_update[0][1])
        self.assertNotIn("status", to_update[0][1])

    def test_payload_differing_only_in_liveness_reads_as_unchanged(self):
        """Not an update at all: nothing changed that ingest may write."""
        hidden = stored()
        payload = incoming()  # identical content, active status
        _, to_update, unchanged = partition_set_diff([payload], [hidden])
        self.assertEqual(to_update, [], "no content change means no write")
        self.assertEqual(unchanged, [hidden["id"]])

    def test_expired_row_is_still_revivable(self):
        """Expiry is ingest's own verdict; it is not a moderator's decision."""
        expired = stored(status="expired", is_active=False)
        _, to_update, _ = partition_set_diff([incoming(description="back on the board")], [expired])
        self.assertEqual(len(to_update), 1)
        row = to_update[0][1]
        self.assertEqual(row.get("is_active"), True, "an expired row may come back")
        self.assertEqual(row.get("status"), "active")

    def test_strip_is_a_no_op_for_a_live_row(self):
        job = incoming()
        strip_moderation_columns(job, stored(status="active", is_active=True))
        self.assertEqual(job["is_active"], True)
        self.assertEqual(job["status"], "active")


if __name__ == "__main__":
    unittest.main()
