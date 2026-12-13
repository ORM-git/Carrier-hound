"""A field the payload does not state is not a change.

Measured on heidelberg, 12 Dec 2026: a re-fetch of 40 rows, minutes after a write, produced 0 unchanged and
40 to_update while every persisted column matched what was stored. The cause is the content fingerprint.
It includes remote_eligibility, the Workday payload leaves it None, the column default stores 'unknown', and
the two render as "" and "unknown", so an unchanged row never matches its stored twin. Every Workday row was
therefore rewritten on every run and "unchanged 0" was structural, not a real change count.
"""

from __future__ import annotations

import unittest

from scripts.scraper.engine import partition_set_diff

BOARD = "workday:heidelberg:careersHEIDELBERG"
JOB_ID = "heidelberg:careersHEIDELBERG:R2026-01246"
APPLY = "https://heidelberg.wd502.myworkdayjobs.com/en-US/careersHEIDELBERG/job/Ludwigsburg/Elektriker_R2026-01246"


def stored_row(**over):
    """A row as Postgres holds it: remote_eligibility carries the column default, which no Workday payload sets."""
    row = {
        "id": "11111111-1111-1111-1111-111111111111",
        "company": "Heidelberg",
        "company_id": "22222222-2222-2222-2222-222222222222",
        "title": "Elektriker (m/w/d)",
        "location": "Ludwigsburg",
        "description": "Elektriker (m/w/d) R2026-01246",
        "posted_at": None,
        "apply_url": APPLY,
        "source_url": APPLY,
        "source_id": BOARD,
        "source_job_id": JOB_ID,
        "source_type": "workday",
        "source_priority": 1,
        "status": "active",
        "is_active": True,
        "verified": True,
        "remote_eligibility": "unknown",
        "remote_scope": "onsite",
        "job_type": "full-time",
        "category": "engineering",
        "role_category": "OTHER",
        "currency": "USD",
        "logo_url": "https://www.google.com/s2/favicons?domain=heidelberg.com&sz=128",
        "canonical_domain": "heidelberg.com",
        "skills": [],
        "top_keywords": [],
    }
    row.update(over)
    return row


def payload_from(row, **over):
    """The same row as the Workday fetcher builds it: every stored column, except remote_eligibility is unstated."""
    payload = {k: v for k, v in row.items() if k != "id"}
    payload["remote_eligibility"] = None
    payload["last_seen_at"] = "2026-12-12T06:40:00+00:00"
    payload.update(over)
    return payload


class UnstatedFieldIsNotAChange(unittest.TestCase):
    def test_unstated_remote_eligibility_does_not_force_an_update(self):
        row = stored_row()
        inserts, updates, unchanged = partition_set_diff([payload_from(row)], [row])
        self.assertEqual(inserts, [])
        self.assertEqual(updates, [], "a column default the payload never states must not count as a change")
        self.assertEqual(unchanged, [row["id"]])

    def test_a_stated_remote_eligibility_is_still_compared(self):
        row = stored_row()
        payload = payload_from(row, remote_eligibility="worldwide")
        inserts, updates, unchanged = partition_set_diff([payload], [row])
        self.assertEqual(len(updates), 1, "a value the payload does state must still be compared")
        self.assertEqual(unchanged, [])

    def test_a_stated_title_change_still_updates(self):
        row = stored_row()
        payload = payload_from(row, title="Elektroniker (m/w/d)")
        inserts, updates, unchanged = partition_set_diff([payload], [row])
        self.assertEqual(len(updates), 1)
        self.assertEqual(unchanged, [])

    def test_the_unstated_value_is_kept_not_blanked_on_write(self):
        row = stored_row()
        payload = payload_from(row)
        _inserts, updates, _unchanged = partition_set_diff([payload], [row])
        if updates:  # only meaningful while the update path is taken
            _ex_id, sent = updates[0]
            self.assertEqual(sent.get("remote_eligibility"), "unknown", "the stored value must not be overwritten")


if __name__ == "__main__":
    unittest.main()
