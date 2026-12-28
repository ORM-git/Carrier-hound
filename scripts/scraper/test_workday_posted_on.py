"""Workday states a posting AGE, not a date, and the row build never read it (28 Dec 2026).

The CXS jobs endpoint returns `postedOn` as a relative string: "Posted Today", "Posted Yesterday",
"Posted 3 Days Ago", "Posted 30+ Days Ago". The row build hardcoded `posted_at=None`, which is why 98.3% of 7,026
workday rows carried no date and, with the feed ordering `posted_at DESC NULLS LAST`, were unreachable.

What these cells hold:
  1. The exact ages convert to a real date, driven by a patched clock so the assertion is not today-dependent.
  2. "Posted 30+ Days Ago" stays NULL. It is a floor - at least 30 days old, with no way to say how old - and a
     guessed date is worse than no date: it would enter the feed as a real posting time and be wrong by an unknown
     amount. This cell exists so nobody later "fixes" the floor into a wrong date.
  3. Anything else - a malformed string, a different wording, a non-string - stays null rather than defaulting to now.
  4. The row build actually calls the parser: a regression to `posted_at=None` fails a cell here.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from scripts.scraper import fetchers

CLOCK = "2026-12-28T08:00:00+00:00"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Posted Today", "2026-12-28T00:00:00+00:00"),
        ("Posted Yesterday", "2026-12-27T00:00:00+00:00"),
        ("Posted 1 Day Ago", "2026-12-27T00:00:00+00:00"),
        ("Posted 3 Days Ago", "2026-12-25T00:00:00+00:00"),
        ("Posted 14 Days Ago", "2026-12-14T00:00:00+00:00"),
        ("posted today", "2026-12-28T00:00:00+00:00"),          # the field is not case-stable
        ("  Posted 3 Days Ago  ", "2026-12-25T00:00:00+00:00"),
    ],
)
def test_an_exact_age_becomes_a_date(raw: str, expected: str) -> None:
    assert fetchers._parse_workday_posted_on(raw, now_iso=CLOCK) == expected


def test_the_clock_comes_from_the_run_when_not_supplied() -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK):
        assert fetchers._parse_workday_posted_on("Posted Today") == "2026-12-28T00:00:00+00:00"
        assert fetchers._parse_workday_posted_on("Posted 2 Days Ago") == "2026-12-26T00:00:00+00:00"


@pytest.mark.parametrize(
    "raw",
    ["Posted 30+ Days Ago", "Posted 60+ Days Ago", "Posted 30+ days ago", "nonsense", "", None, 3, {"postedOn": "x"}],
    ids=repr,
)
def test_a_floor_or_a_shape_we_do_not_recognise_stays_null(raw: Any) -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK):
        assert fetchers._parse_workday_posted_on(raw) is None


def test_a_workday_row_carries_the_date_it_states() -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK):
        job = fetchers.build_normalized_job(
            seed={"name": "Acme", "slug": "acme", "canonical_domain": "acme.com", "tenant": "acme", "site": "Careers"},
            source="workday", source_type="workday", source_id="workday:acme:Careers",
            source_job_id="acme:Careers:R1", title="Backend Engineer", location="Austin, TX",
            apply_url="https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/R1",
            posted_at=fetchers._parse_workday_posted_on("Posted 5 Days Ago"),
        )
    assert job["posted_at"] == "2026-12-23T00:00:00+00:00"


def test_the_workday_row_build_reads_posted_on() -> None:
    # A regression to `posted_at=None` would pass every other cell in this file, so pin the call itself.
    src = Path(__file__).with_name("fetchers.py").read_text(encoding="utf-8")
    assert 'posted_at=_parse_workday_posted_on(item.get("postedOn"))' in src
    workday_block = src[src.index('source="workday"'):src.index('source="workday"') + 1200]
    assert "posted_at=None" not in workday_block, "the workday row build must not hardcode a null date again"
