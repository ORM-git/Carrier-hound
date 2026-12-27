"""Row 82 gap, OFFLINE ONLY: per-source alert records from ingest-run snapshots.

Emits alert RECORDS (plain dicts) for four conditions the merged row 82 work does not cover:

  source_silent      a source's fetched count collapsed vs its OWN baseline (median of its earlier runs)
  duplicate_surge    a source's duplicate_skipped / fetched rate jumped vs its OWN baseline rate
  coverage_drop      boards expected (inventory) vs boards seen in the latest run, per provider
  stale_but_listed   jobs still listed whose last_seen_at is older than the stale limit

Already merged and NOT redone here: absolute duplicate/repost rates, freshness-lag quantiles and
country x occupation coverage cells (#955 src/lib/ingestion/alertMetrics.ts, #979
scripts/scraper/alert_metric_calculators.py), Workday freshness-lag events (#916). See docs/alerts-design.md.

Rules:
  * "now" is always an injected parameter. The wall clock is never read.
  * Runs with finished_at after "now" are ignored (counted in skipped), never evaluated.
  * Every alert carries type, source, evidence (numbers only, none null) and the threshold used.
    An alert whose evidence would be missing a number is not emitted; the case is listed in skipped.
  * No network, database, notification or pipeline wiring. Output is data for a reader.

Input (contractVersion "alerts-sources-input-v1"), fields are a subset of ingest_report per_source columns:
  {"runs": [{"run_id", "finished_at", "sources": [{"source", "fetched", "duplicate_skipped"}]}],
   "expected_boards": ["provider:board", ...],
   "listed_jobs": [{"id", "source", "last_seen_at"}]}
A run's "source" is the board key "provider:board"; the provider is the part before the first ":".

  python scripts/analysis/alerts_sources.py --input scripts/fixtures/alerts_sources_clean.json \
      --now 2026-12-03T06:00:00Z
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------------------------------------------
# THRESHOLDS (proposal values, not owner-approved). Each alert echoes the entries it used under "threshold".
# ---------------------------------------------------------------------------------------------------------------
THRESHOLDS: dict[str, dict[str, float | int]] = {
    "source_silent": {
        "baseline_runs": 7,            # at most this many earlier runs (newest first) form the source's baseline
        "min_baseline_runs": 3,        # fewer earlier runs with the source -> no baseline, skipped (not an alert)
        "min_baseline_fetched": 10,    # baseline median below this -> too small to call silence, skipped
        "max_ratio": 0.10,             # alert when latest fetched <= max_ratio * baseline median (absent counts as 0)
    },
    "duplicate_surge": {
        "baseline_runs": 7,
        "min_baseline_runs": 3,
        "min_fetched": 20,             # latest fetched below this -> rate too noisy, skipped
        "multiplier": 3.0,             # alert when latest rate >= multiplier * baseline median rate ...
        "min_abs_increase": 0.10,      # ... AND latest rate - baseline rate >= this (handles a 0 baseline)
    },
    "coverage_drop": {
        "min_coverage_ratio": 0.90,    # alert when seen / expected < this, per provider
    },
    "stale_but_listed": {
        "max_age_hours": 72,           # a listed job not seen for longer than this is stale
        "min_stale_jobs": 1,           # alert when a source has at least this many stale listed jobs
    },
}

CONTRACT_VERSION = "alerts-sources-v1"
INPUT_CONTRACT = "alerts-sources-input-v1"
STATUS = "OFFLINE_ONLY"
ALERT_TYPES = ("source_silent", "duplicate_surge", "coverage_drop", "stale_but_listed")


def parse_ts(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else None


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def provider_of(board: str) -> str:
    return board.split(":", 1)[0]


def _alert(kind: str, source: str, evidence: dict[str, Any], threshold: dict[str, Any]) -> dict[str, Any]:
    bad = [k for k, v in evidence.items() if not _num(v)]
    if bad:  # contract: no alert without evidence numbers
        raise ValueError(f"{kind}/{source}: evidence not numeric: {', '.join(bad)}")
    return {"type": kind, "source": source, "evidence": evidence, "threshold": dict(threshold)}


def _ordered_runs(doc: dict[str, Any], now: datetime, skipped: list[dict[str, Any]]) -> list[dict[str, Any]]:
    runs = []
    for r in doc.get("runs") or []:
        ts = parse_ts(r.get("finished_at")) if isinstance(r, dict) else None
        rid = r.get("run_id") if isinstance(r, dict) else None
        if ts is None:
            skipped.append({"reason": "run_without_valid_finished_at", "run_id": rid})
        elif ts > now:
            skipped.append({"reason": "run_after_now", "run_id": rid})
        else:
            runs.append((ts, str(rid), r))
    runs.sort(key=lambda t: (t[0], t[1]))
    return [r for _, _, r in runs]


def _per_source(run: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {str(s["source"]): s for s in run.get("sources") or [] if isinstance(s, dict) and s.get("source")}


def _baseline(history: list[dict[str, Any]], source: str, limit: int) -> list[dict[str, Any]]:
    rows = [h[source] for h in reversed(history) if source in h]
    return rows[:limit]


def eval_source_silent(runs: list[dict[str, Any]], skipped: list[dict[str, Any]]) -> list[dict[str, Any]]:
    t = THRESHOLDS["source_silent"]
    if not runs:
        return []
    latest, history = _per_source(runs[-1]), [_per_source(r) for r in runs[:-1]]
    sources = sorted({s for h in history for s in h} | set(latest))
    out = []
    for src in sources:
        base = [b["fetched"] for b in _baseline(history, src, int(t["baseline_runs"])) if _num(b.get("fetched"))]
        if len(base) < t["min_baseline_runs"]:
            skipped.append({"reason": "source_silent_no_baseline", "source": src, "baseline_runs": len(base)})
            continue
        med = statistics.median(base)
        if med < t["min_baseline_fetched"]:
            continue
        cur = latest.get(src, {}).get("fetched", 0) if src in latest else 0
        if not _num(cur):
            skipped.append({"reason": "source_silent_latest_not_numeric", "source": src})
            continue
        ratio = cur / med
        if ratio <= t["max_ratio"]:
            out.append(_alert("source_silent", src, {
                "latest_fetched": cur, "baseline_median_fetched": med, "baseline_runs": len(base),
                "ratio": round(ratio, 4), "absent_in_latest_run": int(src not in latest)}, t))
    return out


def eval_duplicate_surge(runs: list[dict[str, Any]], skipped: list[dict[str, Any]]) -> list[dict[str, Any]]:
    t = THRESHOLDS["duplicate_surge"]
    if not runs:
        return []
    latest, history = _per_source(runs[-1]), [_per_source(r) for r in runs[:-1]]
    out = []

    def rate(row: dict[str, Any]) -> float | None:
        f, d = row.get("fetched"), row.get("duplicate_skipped")
        return d / f if _num(f) and _num(d) and f > 0 else None

    for src in sorted(latest):
        row = latest[src]
        cur = rate(row)
        if cur is None or row["fetched"] < t["min_fetched"]:
            continue
        base = [r for r in (rate(b) for b in _baseline(history, src, int(t["baseline_runs"]))) if r is not None]
        if len(base) < t["min_baseline_runs"]:
            skipped.append({"reason": "duplicate_surge_no_baseline", "source": src, "baseline_runs": len(base)})
            continue
        med = statistics.median(base)
        if cur >= t["multiplier"] * med and cur - med >= t["min_abs_increase"]:
            out.append(_alert("duplicate_surge", src, {
                "latest_fetched": row["fetched"], "latest_duplicate_skipped": row["duplicate_skipped"],
                "latest_duplicate_rate": round(cur, 4), "baseline_median_rate": round(med, 4),
                "baseline_runs": len(base)}, t))
    return out


def eval_coverage_drop(doc: dict[str, Any], runs: list[dict[str, Any]], skipped: list[dict[str, Any]]) -> list[dict[str, Any]]:
    t = THRESHOLDS["coverage_drop"]
    expected = sorted({str(b) for b in doc.get("expected_boards") or [] if isinstance(b, str) and b})
    if not expected:
        skipped.append({"reason": "coverage_no_expected_boards"})
        return []
    if not runs:
        skipped.append({"reason": "coverage_no_run_at_or_before_now"})
        return []
    seen = set(_per_source(runs[-1]))
    out = []
    for prov in sorted({provider_of(b) for b in expected}):
        exp = [b for b in expected if provider_of(b) == prov]
        hit = [b for b in exp if b in seen]
        ratio = len(hit) / len(exp)
        if ratio < t["min_coverage_ratio"]:
            a = _alert("coverage_drop", prov, {
                "boards_expected": len(exp), "boards_seen": len(hit), "boards_missing": len(exp) - len(hit),
                "coverage_ratio": round(ratio, 4)}, t)
            a["missing_boards"] = sorted(set(exp) - set(hit))[:20]  # names, not evidence numbers
            out.append(a)
    return out


def eval_stale_but_listed(doc: dict[str, Any], now: datetime, skipped: list[dict[str, Any]]) -> list[dict[str, Any]]:
    t = THRESHOLDS["stale_but_listed"]
    by_src: dict[str, list[float]] = {}
    listed: dict[str, int] = {}
    for j in doc.get("listed_jobs") or []:
        if not isinstance(j, dict) or not j.get("source"):
            continue
        src = str(j["source"])
        listed[src] = listed.get(src, 0) + 1
        seen = parse_ts(j.get("last_seen_at"))
        if seen is None or seen > now:
            skipped.append({"reason": "listed_job_unverifiable_last_seen_at", "source": src, "id": j.get("id")})
            continue
        age = (now - seen).total_seconds() / 3600
        if age > t["max_age_hours"]:
            by_src.setdefault(src, []).append(age)
    out = []
    for src in sorted(by_src):
        ages = by_src[src]
        if len(ages) >= t["min_stale_jobs"]:
            out.append(_alert("stale_but_listed", src, {
                "stale_listed_jobs": len(ages), "listed_jobs": listed[src],
                "oldest_last_seen_age_hours": round(max(ages), 2)}, t))
    return out


def evaluate(doc: dict[str, Any], now: datetime) -> dict[str, Any]:
    if not isinstance(doc, dict) or doc.get("contractVersion") != INPUT_CONTRACT:
        raise ValueError(f"input: contractVersion must be {INPUT_CONTRACT!r}")
    if not isinstance(now, datetime) or now.tzinfo is None:
        raise ValueError("now must be a timezone-aware datetime (injected; the wall clock is never read)")
    skipped: list[dict[str, Any]] = []
    runs = _ordered_runs(doc, now, skipped)
    alerts = (eval_source_silent(runs, skipped) + eval_duplicate_surge(runs, skipped)
              + eval_coverage_drop(doc, runs, skipped) + eval_stale_but_listed(doc, now, skipped))
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "now": now.isoformat().replace("+00:00", "Z"),
            "latest_run_id": runs[-1].get("run_id") if runs else None, "runs_evaluated": len(runs),
            "alerts": alerts, "skipped": skipped, "sent": False, "wired": False}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--input", required=True)
    ap.add_argument("--now", required=True, help="ISO-8601 with timezone; the only clock")
    a = ap.parse_args(argv)
    now = parse_ts(a.now)
    if now is None:
        ap.error("--now must be ISO-8601 with a timezone")
    doc = json.loads(Path(a.input).read_text(encoding="utf-8"))
    print(json.dumps(evaluate(doc, now), indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
