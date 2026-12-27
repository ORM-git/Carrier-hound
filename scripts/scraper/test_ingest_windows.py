"""The ingest's stamp window is one number in one file, and each language reads its own.

Why this cell exists: the Python set-diff skip and the TypeScript detail-reuse rule ask the same question - is this
row's stored last_seen_at fresh enough that a second write (or a second fetch) would be waste? - and a window written
twice is two windows. The failure is quiet in both directions: a row stamped twice a run, or a detail fetched on
every run because the reader and the writer disagree by an hour. This pins the Python side to the shared file and to
the same value the TypeScript reader returns.

Run: python -m pytest -q scripts/scraper/test_ingest_windows.py
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

import pytest

from scripts.scraper import ingest_windows
from scripts.scraper.ingest_windows import (
    DEFAULT_STAMP_WINDOW_HOURS,
    reset_cache,
    seen_within_stamp_window,
    stamp_window_cutoff,
    stamp_window_hours,
)


@pytest.fixture(autouse=True)
def _clear_cache():
    reset_cache()
    yield
    reset_cache()


def test_window_comes_from_the_shared_file() -> None:
    raw = json.loads(ingest_windows.CONFIG_PATH.read_text(encoding="utf-8"))
    assert stamp_window_hours() == float(raw["stamp_window_hours"])
    # The reuse window is the TypeScript side's, and it is deliberately longer: this module must not read it.
    assert stamp_window_hours() < float(raw["detail_reuse_window_hours"])


def test_window_is_short_enough_that_a_skipped_row_is_stamped_again_before_it_expires() -> None:
    # Python's expiry is JOB_EXPIRY_DAYS = 7 (scripts/scraper/persistence.py). A skip window that reaches anywhere
    # near it would let cleanup expire a row this engine deliberately left alone.
    from scripts.scraper.persistence import JOB_EXPIRY_DAYS

    assert stamp_window_hours() < JOB_EXPIRY_DAYS * 24


def test_both_languages_read_the_same_file() -> None:
    # The TypeScript reader resolves scripts/config/ingest-windows.json from scripts/utils/; this is that path.
    ts_file = Path(__file__).resolve().parents[1] / "config" / "ingest-windows.json"
    assert ingest_windows.CONFIG_PATH == ts_file


def test_fresh_and_stale_stamps() -> None:
    now = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
    inside = (now - timedelta(hours=stamp_window_hours() / 2)).isoformat()
    outside = (now - timedelta(hours=stamp_window_hours() + 1)).isoformat()
    assert seen_within_stamp_window(inside, now) is True
    assert seen_within_stamp_window(outside, now) is False


def test_unreadable_stamps_are_not_fresh() -> None:
    # A row we cannot date is a row we stamp: the cost is one heartbeat, and the alternative is a live row whose stamp
    # stops moving on the strength of a value nobody could read.
    assert seen_within_stamp_window(None) is False
    assert seen_within_stamp_window("") is False
    assert seen_within_stamp_window("not-a-date") is False


def test_iso_with_z_suffix_is_understood() -> None:
    # PostgREST returns timestamps like 2026-12-22T06:30:00.123456+00:00, but a Z appears often enough to matter.
    now = datetime.now(timezone.utc)
    stamped = (now - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
    assert seen_within_stamp_window(stamped) is True


def test_cutoff_is_the_window_before_now() -> None:
    now = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
    assert stamp_window_cutoff(now) == now - timedelta(hours=stamp_window_hours())


def test_missing_file_falls_back_and_says_so(monkeypatch, capsys) -> None:
    monkeypatch.setattr(ingest_windows, "CONFIG_PATH", Path("/nonexistent/ingest-windows.json"))
    reset_cache()
    assert stamp_window_hours() == DEFAULT_STAMP_WINDOW_HOURS
    assert "could not read" in capsys.readouterr().err
