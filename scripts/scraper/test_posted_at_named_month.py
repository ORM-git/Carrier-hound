"""Amazon's posting date is a real date in a written format, and we were dropping it (28 Dec 2026).

`search.json` returns `posted_date: "December 28, 2026"`. The fetcher passes it to `build_normalized_job`, and
`_normalize_iso_date` returned None because it accepted only ISO strings and numeric timestamps: `fromisoformat` raises
on a month name, `_resolve_named_zone` returns None, and the row was written with no posting date. 6,372 active rows
carried no posted_at for that reason, and the feed orders posted_at DESC NULLS LAST, so they were unreachable.

What these cells hold, in order of what would go wrong without them:
  1. The amazon shape parses to a real date, end to end through the row builder.
  2. A full date in any of the four orders parses; a partial one does not.
  3. A relative string stays null. "Posted Today" and "Posted 30+ Days Ago" are not dates, and a guessed date is worse
     than a null one - the workday cohort sends exactly those.
  4. Nothing that already parsed changed: ISO strings, offsets and epochs keep their values.
"""
from __future__ import annotations

from typing import Any
from unittest.mock import patch

import pytest

from scripts.scraper import fetchers

CLOCK = "2026-12-28T08:00:00+00:00"


def _seed() -> dict[str, Any]:
    return {"name": "Amazon", "slug": "amazon", "canonical_domain": "amazon.jobs", "tenant": "amazon", "site": "Jobs"}


def _amazon_row(posted_at: Any) -> dict[str, Any]:
    return fetchers.build_normalized_job(
        seed=_seed(), source="amazon", source_type="amazon", source_id="amazon",
        source_job_id="amazon:1234", title="Software Development Engineer", location="Seattle, WA",
        apply_url="https://www.amazon.jobs/en/jobs/1234", posted_at=posted_at,
    )


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("December 28, 2026", "2026-12-28T00:00:00+00:00"),
        ("Dec 28, 2026", "2026-12-28T00:00:00+00:00"),
        ("28 December 2026", "2026-12-28T00:00:00+00:00"),
        ("28 Dec 2026", "2026-12-28T00:00:00+00:00"),
        ("  December 28, 2026  ", "2026-12-28T00:00:00+00:00"),
    ],
)
def test_a_written_out_full_date_is_a_stated_date(raw: str, expected: str) -> None:
    assert fetchers._normalize_iso_date(raw) == expected


def test_the_amazon_row_keeps_its_posting_date() -> None:
    # The end-to-end path: this is the row the writer stores, and it carried a null before the parser was widened.
    with patch.object(fetchers, "_iso_now", return_value=CLOCK):
        row = _amazon_row("December 28, 2026")
    assert row["posted_at"] == "2026-12-28T00:00:00+00:00"
    assert row["last_seen_at"] == CLOCK  # the observation stamp is still separate from the posting date


@pytest.mark.parametrize(
    "raw",
    [
        "Posted Today",
        "Posted Yesterday",
        "Posted 3 Days Ago",
        "Posted 30+ Days Ago",
        "December 2026",          # a month is not a date
        "28 December",            # no year
        "December 32, 2026",      # a day that does not exist
        "Smarch 3, 2026",         # a month that does not exist
        "not-a-date",
        "",
        None,
    ],
    ids=repr,
)
def test_anything_less_than_a_full_date_stays_null(raw: Any) -> None:
    # The workday cohort sends "Posted Today" and "Posted 30+ Days Ago"; a floor is not a date and must not become one.
    with patch.object(fetchers, "_iso_now", return_value=CLOCK):
        assert fetchers._normalize_iso_date(raw) is None
        assert _amazon_row(raw)["posted_at"] is None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2026-12-28T10:30:00Z", "2026-12-28T10:30:00+00:00"),
        ("2026-12-28T16:00:00+05:30", "2026-12-28T16:00:00+05:30"),
        (1763634600, "2025-11-20T10:30:00+00:00"),      # epoch seconds
        (1763634600000, "2025-11-20T10:30:00+00:00"),    # epoch milliseconds
    ],
)
def test_formats_that_already_parsed_are_unchanged(raw: Any, expected: str) -> None:
    assert fetchers._normalize_iso_date(raw) == expected
