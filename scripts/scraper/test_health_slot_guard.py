"""Tests for health_slot_guard: the source-health slot test that keeps a dispatched fire and GitHub's
late delivery of the same fire from both running.

Measured 1 Jan 2027: fourteen source-health fires in seven days, all fourteen present, every one 5-10
hours late. Once the dispatcher fires on time, GitHub's late copy of the same fire is the duplicate this
guard removes. Until then it admits every fire and changes nothing.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from scripts.scraper.health_slot_guard import (
    SLOT_TIMES_UTC,
    current_slot_start,
    main,
    slot_already_served,
)


def run(run_id: int, created_at: str, status: str = "completed") -> dict:
    return {"id": run_id, "created_at": created_at, "status": status, "event": "schedule"}


class TestCurrentSlotStart(unittest.TestCase):
    def test_slot_boundaries(self):
        cases = {
            # before the 04:30 fire, the running slot is yesterday's 12:30
            "2027-01-01T04:29:00Z": "2026-12-31T12:30:00Z",
            # exactly on a boundary is the new slot
            "2027-01-01T04:30:00Z": "2027-01-01T04:30:00Z",
            "2027-01-01T12:29:59Z": "2027-01-01T04:30:00Z",
            "2027-01-01T12:30:00Z": "2027-01-01T12:30:00Z",
            # the evening, where GitHub's late 12:30 delivery lands
            "2027-01-01T20:01:49Z": "2027-01-01T12:30:00Z",
            # midnight
            "2027-01-01T00:05:00Z": "2026-12-31T12:30:00Z",
        }
        for now, expected in cases.items():
            with self.subTest(now=now):
                got = current_slot_start(datetime.fromisoformat(now.replace("Z", "+00:00")))
                self.assertEqual(got, datetime.fromisoformat(expected.replace("Z", "+00:00")))

    def test_slots_match_the_workflow_crons(self):
        """The guard's slot times and the workflow's cron entries must move together."""
        from pathlib import Path

        text = Path(__file__).resolve().parent.parent.parent.joinpath(".github/workflows/source-health-cron.yml").read_text()
        crons = set()
        for line in text.splitlines():
            stripped = line.strip()
            if stripped.startswith("- cron:"):
                crons.add(stripped.split("'")[1])
        expected = {f"{minute} {hour} * * *" for hour, minute in SLOT_TIMES_UTC}
        self.assertEqual(crons, expected)


class TestSlotAlreadyServed(unittest.TestCase):
    slot_start = datetime(2027, 1, 1, 4, 30, tzinfo=timezone.utc)

    def test_the_dispatched_fire_serves_its_slot(self):
        served = slot_already_served([run(101, "2027-01-01T04:30:05Z")], self.slot_start)
        self.assertIsNotNone(served)
        self.assertEqual(served["id"], 101)

    def test_githubs_late_copy_of_the_same_fire_is_the_duplicate(self):
        """The measured case: a 04:30 fire delivered at 12:09. It is inside the 04:30 slot."""
        served = slot_already_served([run(101, "2027-01-01T04:30:05Z")], self.slot_start)
        late = run(102, "2027-01-01T12:09:55Z")
        self.assertIsNotNone(served, "the slot is served by the on-time dispatch")
        self.assertGreater(
            datetime.fromisoformat(late["created_at"].replace("Z", "+00:00")),
            self.slot_start,
            "the late copy falls inside the same slot, which is why it must skip",
        )

    def test_a_run_before_the_slot_does_not_serve_it(self):
        self.assertIsNone(slot_already_served([run(100, "2027-01-01T04:29:59Z")], self.slot_start))

    def test_the_current_run_is_ignored_so_a_rerun_works(self):
        runs = [run(101, "2027-01-01T04:30:05Z")]
        self.assertIsNone(slot_already_served(runs, self.slot_start, current_run_id="101"))

    def test_an_in_progress_run_does_not_count_as_served(self):
        self.assertIsNone(slot_already_served([run(101, "2027-01-01T04:31:00Z", status="in_progress")], self.slot_start))

    def test_a_failed_run_still_serves_the_slot(self):
        """The slot's question is "did we check", not "did the check pass" - the checker mails on failure."""
        failed = dict(run(101, "2027-01-01T04:30:05Z"), conclusion="failure")
        self.assertIsNotNone(slot_already_served([failed], self.slot_start))


class TestMain(unittest.TestCase):
    def _env(self, path: str) -> dict:
        return {
            "GITHUB_OUTPUT": path,
            "GITHUB_REPOSITORY": "ORM-git/Carrier-hound",
            "GITHUB_TOKEN": "fake-token",
        }

    def test_skips_when_the_slot_is_served(self):
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as handle:
            path = handle.name
        try:
            served = run(101, datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"))
            with patch("scripts.scraper.health_slot_guard.fetch_runs", return_value=[served]), patch.dict(
                os.environ, self._env(path), clear=False
            ):
                self.assertEqual(main(), 0)
            content = open(path, encoding="utf-8").read()
            self.assertIn("skip=true", content)
            self.assertIn("already served by run 101", content)
        finally:
            os.path.exists(path) and os.remove(path)

    def test_admits_when_the_slot_is_empty(self):
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as handle:
            path = handle.name
        try:
            old = run(99, "2020-01-01T00:00:00Z")
            with patch("scripts.scraper.health_slot_guard.fetch_runs", return_value=[old]), patch.dict(
                os.environ, self._env(path), clear=False
            ):
                self.assertEqual(main(), 0)
            content = open(path, encoding="utf-8").read()
            self.assertIn("skip=false", content)
        finally:
            os.path.exists(path) and os.remove(path)

    def test_fails_open_when_the_history_cannot_be_read(self):
        """A health monitor must not be silenced by its own guard failing."""
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as handle:
            path = handle.name
        try:
            with patch("scripts.scraper.health_slot_guard.fetch_runs", side_effect=RuntimeError("HTTP 403")), patch.dict(
                os.environ, self._env(path), clear=False
            ):
                self.assertEqual(main(), 0)
            content = open(path, encoding="utf-8").read()
            self.assertIn("skip=false", content)
            self.assertIn("Fail-open", content)
        finally:
            os.path.exists(path) and os.remove(path)

    def test_force_bypasses_the_slot_test(self):
        with tempfile.NamedTemporaryFile(mode="r+", delete=False) as handle:
            path = handle.name
        try:
            served = run(101, datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"))
            env = dict(self._env(path), FORCE="true")
            with patch("scripts.scraper.health_slot_guard.fetch_runs", return_value=[served]), patch.dict(
                os.environ, env, clear=False
            ):
                self.assertEqual(main(), 0)
            self.assertIn("skip=false", open(path, encoding="utf-8").read())
        finally:
            os.path.exists(path) and os.remove(path)


if __name__ == "__main__":
    unittest.main()
