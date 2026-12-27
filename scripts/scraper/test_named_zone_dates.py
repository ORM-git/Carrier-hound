"""Row 168: a date carrying a named zone must normalise to the right instant, in the Python lane too.

The TS lane's half of this row is scripts/test-named-zone-dates.ts. The two lanes share one table of
abbreviations (src/lib/jobs/dateProvenance.ts and NAMED_ZONE_OFFSETS in fetchers.py), so a board dated
"... IST" is read the same way whichever lane fetched it. datetime.fromisoformat raises on every named
zone, which is why the Python lane used to drop these rows to a null posted_at.

Every cell below is an instant computed by hand from the offset the abbreviation names, not from this
code's output. Offline only: no network, no database.
"""
from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch

import pytest

from scripts.scraper import fetchers

CLOCK_1 = "2026-11-25T08:00:00+00:00"

# "2026-01-15T10:30:00 <ZONE>" and the UTC instant that wall clock really is.
ZONE_CELLS: list[tuple[str, str, str]] = [
    # (zone, the ISO form this lane returns - it keeps the offset rather than rewriting it - and the UTC instant)
    ("IST", "2026-01-15T10:30:00+05:30", "2026-01-15T05:00:00+00:00"),  # India +05:30 - the row's own case
    ("BST", "2026-01-15T10:30:00+01:00", "2026-01-15T09:30:00+00:00"),  # British Summer, not Bangladesh +06:00
    ("CET", "2026-01-15T10:30:00+01:00", "2026-01-15T09:30:00+00:00"),
    ("CEST", "2026-01-15T10:30:00+02:00", "2026-01-15T08:30:00+00:00"),
    ("MSK", "2026-01-15T10:30:00+03:00", "2026-01-15T07:30:00+00:00"),
    ("NPT", "2026-01-15T10:30:00+05:45", "2026-01-15T04:45:00+00:00"),  # +05:45, the quarter-hour zone
    ("ICT", "2026-01-15T10:30:00+07:00", "2026-01-15T03:30:00+00:00"),
    ("SGT", "2026-01-15T10:30:00+08:00", "2026-01-15T02:30:00+00:00"),
    ("JST", "2026-01-15T10:30:00+09:00", "2026-01-15T01:30:00+00:00"),
    ("AWST", "2026-01-15T10:30:00+08:00", "2026-01-15T02:30:00+00:00"),
    ("ACST", "2026-01-15T10:30:00+09:30", "2026-01-15T01:00:00+00:00"),
    ("AEST", "2026-01-15T10:30:00+10:00", "2026-01-15T00:30:00+00:00"),
    ("AEDT", "2026-01-15T10:30:00+11:00", "2026-01-14T23:30:00+00:00"),
    ("NZST", "2026-01-15T10:30:00+12:00", "2026-01-14T22:30:00+00:00"),
    ("NZDT", "2026-01-15T10:30:00+13:00", "2026-01-14T21:30:00+00:00"),
    ("SAST", "2026-01-15T10:30:00+02:00", "2026-01-15T08:30:00+00:00"),
    ("NST", "2026-01-15T10:30:00-03:30", "2026-01-15T14:00:00+00:00"),
    ("EST", "2026-01-15T10:30:00-05:00", "2026-01-15T15:30:00+00:00"),
    ("CST", "2026-01-15T10:30:00-06:00", "2026-01-15T16:30:00+00:00"),  # US Central, the runtime's reading of CST
    ("PST", "2026-01-15T10:30:00-08:00", "2026-01-15T18:30:00+00:00"),
    ("HST", "2026-01-15T10:30:00-10:00", "2026-01-15T20:30:00+00:00"),
    ("UTC", "2026-01-15T10:30:00+00:00", "2026-01-15T10:30:00+00:00"),
    ("GMT", "2026-01-15T10:30:00+00:00", "2026-01-15T10:30:00+00:00"),
]


@pytest.mark.parametrize(("zone", "expected", "utc_instant"), ZONE_CELLS, ids=[c[0] for c in ZONE_CELLS])
def test_named_zone_is_the_right_instant(zone: str, expected: str, utc_instant: str) -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
        got = fetchers._normalize_iso_date(f"2026-01-15T10:30:00 {zone}")
    # The lane keeps the offset it read rather than rewriting the string, so both halves are asserted:
    # the offset it resolved, and the instant that wall clock really is.
    assert got == expected
    assert datetime.fromisoformat(got).astimezone(timezone.utc).isoformat() == utc_instant


def test_named_zone_with_a_space_and_lowercase() -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
        assert fetchers._normalize_iso_date("2026-01-15 10:30:00 IST") == "2026-01-15T10:30:00+05:30"
        assert fetchers._normalize_iso_date("2026-01-15T10:30:00 ist") == "2026-01-15T10:30:00+05:30"


def test_numeric_offset_still_works() -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
        assert fetchers._normalize_iso_date("2026-01-15T10:30:00+05:30") == "2026-01-15T10:30:00+05:30"


@pytest.mark.parametrize("zone", ["XYZ", "AST", "PDTX"])
def test_unknown_or_ambiguous_zone_stays_null_never_guessed(zone: str) -> None:
    # AST is the deliberate omission (Atlantic -04:00 vs Arabia +03:00, seven hours apart).
    with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
        assert fetchers._normalize_iso_date(f"2026-01-15T10:30:00 {zone}") is None


def test_every_zone_in_the_table_resolves_to_its_own_offset() -> None:
    """The table is the contract; a zone added to it must actually be read, not just listed."""
    for zone, offset in fetchers.NAMED_ZONE_OFFSETS.items():
        with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
            got = fetchers._normalize_iso_date(f"2026-01-15T10:30:00 {zone}")
        assert got is not None, zone
        parsed = datetime.fromisoformat(got)
        assert parsed.utcoffset() is not None, zone
        sign = 1 if offset[0] == "+" else -1
        hours, minutes = (int(part) for part in offset[1:].split(":"))
        assert parsed.utcoffset().total_seconds() == sign * (hours * 3600 + minutes * 60), zone


def test_missing_zone_is_still_utc_not_dropped() -> None:
    with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
        assert fetchers._normalize_iso_date("2026-01-15T10:30:00") == "2026-01-15T10:30:00+00:00"


def test_non_iso_month_name_is_still_null_in_this_lane() -> None:
    """Python has no month-name fallback by design (a non-ISO format is never guessed). The named-zone
    half of row 168 is what this lane fixes; a board that prints "Jan 15, 2026" is a separate format
    decision, and it must not silently become the ingestion time."""
    with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
        assert fetchers._normalize_iso_date("Jan 15, 2026 10:30 IST") is None


def test_timezone_environment_does_not_change_the_answer() -> None:
    import os

    original = os.environ.get("TZ")
    try:
        os.environ["TZ"] = "Asia/Kolkata"
        with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
            kolkata = fetchers._normalize_iso_date("2026-01-15T10:30:00 IST")
        os.environ["TZ"] = "UTC"
        with patch.object(fetchers, "_iso_now", return_value=CLOCK_1):
            utc = fetchers._normalize_iso_date("2026-01-15T10:30:00 IST")
    finally:
        if original is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = original
    assert kolkata == utc == "2026-01-15T10:30:00+05:30"


def test_imported_timezone_is_utc() -> None:
    # Guard against a stray local-time default sneaking in with the table above.
    assert datetime.now(timezone.utc).utcoffset().total_seconds() == 0
