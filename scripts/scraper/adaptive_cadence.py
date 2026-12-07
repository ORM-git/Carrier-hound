"""Row 81: adaptive cadence in the real scheduling path, behind ADAPTIVE_CADENCE (default OFF).

  ADAPTIVE_CADENCE unset/off -> run_ingestion's plan, report and state are untouched (no file read or written).
  ADAPTIVE_CADENCE=dry_run   -> every board is still fetched; the report says which boards WOULD be skipped and the
                                interval the policy would set. No state is written.
  ADAPTIVE_CADENCE=on        -> layer-1 boards whose provider has a floor in scripts/config/adaptive_cadence.json
                                are skipped until due. Needs ADAPTIVE_CADENCE_STATE_PATH (else behaves as dry_run).

The decision is cadence_policy_simulator.propose (the offline policy, unchanged). Safety, by construction:
- Only boards are REMOVED from the cohort's already-selected plan; nothing is added, the rate limiter is not touched.
- Interval never goes below the source's floor (>= the cron period) nor above CAP_MINUTES, which stays below the
  72h stale-expiry window, so a skipped board can never look stale. Unselected boards are never expired.
- A board only lengthens its interval after a complete, fully persisted (or 304-unchanged) fetch. Any failure,
  partial fetch or write veto resets it to the floor, so it is fetched on the next run.
- Missing, corrupt or oversized state = every board due (today's schedule).
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
from typing import Any

from scripts.scraper import cadence_policy_simulator as policy

MODES = ("off", "dry_run", "on")
STATE_VERSION = 1
MAX_ENTRIES = 5000
MAX_FILE_BYTES = 1_000_000
DEFAULT_CONFIG = Path(__file__).resolve().parent.parent / "config" / "adaptive_cadence.json"
EXPIRE_STALE_HOURS = 72  # run_ingestion default; CAP must stay below it
assert policy.CAP_MINUTES < EXPIRE_STALE_HOURS * 60


def mode_from_env(env: dict[str, str] | None = None) -> str:
    raw = ((env if env is not None else os.environ).get("ADAPTIVE_CADENCE") or "off").strip().lower()
    return raw if raw in MODES else "off"  # an unknown value never enables skipping


def load_floors(path: Path = DEFAULT_CONFIG) -> dict[str, int]:
    """{provider: floor minutes}. Floors below the policy floor are refused, not clamped."""
    floors = policy.load_cadence(json.loads(Path(path).read_text(encoding="utf-8")))
    for k, m in floors.items():
        if not policy.FLOOR_MINUTES <= m <= policy.CAP_MINUTES:
            raise policy.CadenceConfigError("invalid_floor", f"{k}: {m} outside [{policy.FLOOR_MINUTES}, {policy.CAP_MINUTES}]")
    return floors


def load_state(path: str | None) -> tuple[dict[str, dict[str, Any]], str]:
    if not path or not Path(path).is_file():
        return {}, "missing"
    try:
        p = Path(path)
        if p.stat().st_size > MAX_FILE_BYTES:
            return {}, "oversized"
        doc = json.loads(p.read_text(encoding="utf-8"))
        boards = doc.get("boards")
        if doc.get("version") != STATE_VERSION or not isinstance(boards, dict) or len(boards) > MAX_ENTRIES:
            return {}, "invalid"
        return boards, "ok"
    except (OSError, ValueError):
        return {}, "corrupt"


def save_state(path: str, boards: dict[str, dict[str, Any]]) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(path).with_suffix(".tmp")
    tmp.write_text(json.dumps({"version": STATE_VERSION, "boards": boards}, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(s: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


def is_due(entry: dict[str, Any] | None, floor: int, now: datetime) -> bool:
    """Due when interval minus half the floor has passed: cron start jitter never skips a floor-interval board."""
    last = _parse((entry or {}).get("lastAttemptAt"))
    if last is None:
        return True
    interval = max(floor, int(entry.get("interval") or floor))
    return (now - last).total_seconds() >= (interval - floor / 2) * 60


def plan(selected: list[dict[str, Any]], mode: str, floors: dict[str, int], boards: dict[str, dict[str, Any]],
         now: datetime) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(plan to run, boards not due). mode 'on' removes the not-due boards; 'dry_run' only lists them."""
    not_due = [{"source": p["id"], "interval_minutes": max(floors[p["type"]], int(boards[p["id"]].get("interval") or 0)),
                "last_attempt_at": boards[p["id"]].get("lastAttemptAt")}
               for p in selected
               if p["kind"] == "layer1" and p["type"] in floors and p["id"] in boards
               and not is_due(boards[p["id"]], floors[p["type"]], now)]
    if mode != "on":
        return selected, not_due
    skip = {d["source"] for d in not_due}
    return [p for p in selected if p["id"] not in skip], not_due


def record(boards: dict[str, dict[str, Any]], board: str, provider: str, floor: int, now: datetime, *,
           ok: bool, seen: int | None) -> dict[str, Any]:
    """Updates one fetched board and returns the policy decision. ok=False resets it to the floor."""
    e = boards.get(board) or {}
    e["lastAttemptAt"] = _iso(now)
    if not ok:
        e.update(interval=floor, streak=0, seen=[])
        boards[board] = e
        return {"source": board, "action": "reset_to_floor", "interval_minutes": floor}
    hist = ([*e.get("seen", []), seen if seen is not None else (e.get("seen") or [0])[-1]])[-policy.MIN_COMPLETE_HISTORY:]
    e.update(seen=hist, streak=int(e.get("streak") or 0) + 1, completeCount=int(e.get("completeCount") or 0) + 1,
             lastCompleteAt=_iso(now))
    current = max(floor, int(e.get("interval") or floor))
    stats = {"source": provider, "board": board, "completenessReasons": [], "completeCount": e["completeCount"],
             "currentCompleteStreak": e["streak"],
             "seenCount": {"consecutiveCompleteDeltas": [{"delta": b - a} for a, b in zip(hist, hist[1:])]},
             "lastCompleteFetch": {"finishedAt": e["lastCompleteAt"]}}
    prop = policy.propose(board, stats, current, now, [], [])
    e["interval"] = min(policy.CAP_MINUTES, max(floor, int(prop["proposedIntervalMinutes"])))
    boards[board] = e
    return {"source": board, "action": prop["action"], "interval_minutes": e["interval"], "reason": prop["reason"]}
