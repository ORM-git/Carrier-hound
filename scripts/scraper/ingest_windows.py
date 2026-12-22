"""The ingest's one reuse window, in hours, read from scripts/config/ingest-windows.json.

Why this module exists (22 Dec 2026). Two rules ask the same question in two languages: the TypeScript
side decides whether a board's stored rows may be reused instead of refetching every detail
(scripts/utils/ingestWindows.ts), and this side decides whether an unchanged row needs its last_seen_at
stamped again. Both read the same file, so the two cannot drift: a window written twice is two windows,
and the failure is invisible - a detail fetched once more on every run, or a row reused after it changed.

A bad or missing file is not fatal: it falls back to the value the file shipped with and says so on stderr,
because the alternative is an ingest that stops on a typo in a config file.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
from typing import Any

CONFIG_PATH = Path(__file__).resolve().parents[1] / "config" / "ingest-windows.json"
DEFAULT_REUSE_WINDOW_HOURS = 24.0

_cached_hours: float | None = None


def reuse_window_hours() -> float:
    """The shared window in hours, cached for the process."""
    global _cached_hours
    if _cached_hours is not None:
        return _cached_hours
    try:
        raw = CONFIG_PATH.read_text(encoding="utf-8")
        parsed: Any = json.loads(raw)
        value = float(parsed.get("reuse_window_hours"))
        if value > 0:
            _cached_hours = value
            return value
        raise ValueError("reuse_window_hours must be positive")
    except Exception as exc:  # noqa: BLE001 - a config read must never stop an ingest
        print(
            f"   WARNING [Ingest Windows] could not read {CONFIG_PATH} ({exc}); using {DEFAULT_REUSE_WINDOW_HOURS}",
            file=sys.stderr,
        )
        _cached_hours = DEFAULT_REUSE_WINDOW_HOURS
        return _cached_hours


def reuse_window_cutoff(now: datetime | None = None) -> datetime:
    """The instant before which a stored last_seen_at counts as stale."""
    moment = now or datetime.now(timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment - timedelta(hours=reuse_window_hours())


def seen_within_reuse_window(stored_last_seen_at: Any, now: datetime | None = None) -> bool:
    """True when a stored last_seen_at is inside the shared window.

    An unparseable or absent value is NOT inside the window: a row we cannot date is a row we stamp, which
    is the safe direction - the cost is one heartbeat, and the alternative is a live row whose stamp stops
    moving on the strength of a value nobody could read.
    """
    if not stored_last_seen_at:
        return False
    try:
        text = str(stored_last_seen_at).strip().replace("Z", "+00:00")
        seen = datetime.fromisoformat(text)
    except ValueError:
        return False
    if seen.tzinfo is None:
        seen = seen.replace(tzinfo=timezone.utc)
    return seen >= reuse_window_cutoff(now)


def reset_cache() -> None:
    """Test seam: forget the cached read so a test can drive the file."""
    global _cached_hours
    _cached_hours = None
