"""Row 82 metric half, DRY RUN ONLY: duplicate/repost rate, freshness-lag quantiles and country/occupation coverage,
computed from supplied #970 seen-event exports, a jobs fixture and an expectation matrix, with a caller clock.
Metric records use #946's alert-record key set so #947's router can read them, but carry severity null and
would_notify null: no firing decision, no routing, no delivery. No apply path, network or database client, and no
caller in any run path. A metric is never a live alert, live baseline, delivery proof or approval.

  python -m scripts.scraper.alert_metric_calculators --seen run1/seen_events.jsonl [--seen ...] --jobs jobs.json \
      --expectations expectations.json --now 2026-12-01T06:00:00Z --out-dir out/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import Counter
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "alert-metrics-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EXPECTATIONS_CONTRACT = "alert-metrics-expectations-v1"
# PROPOSAL thresholds, echoed on every metric, never compared here. Owner decides the real values.
THRESHOLDS = {"duplicate_repost_rate": 0.3, "freshness_lag": 48, "coverage_gap_country": 1, "coverage_gap_occupation": 1}
THRESHOLD_MEANING = {"duplicate_repost_rate": "max share of latest-fetch seen keys that are duplicates or explicit reposts",
                     "freshness_lag": "max p90 hours from posted_at to first seen fetch",
                     "coverage_gap_country": "min jobs per expected country", "coverage_gap_occupation": "min jobs per expected occupation"}
QUANTILES = (50, 90, 99)
IDENTITY_FIELDS = ("board_key", "provider", "token", "shard_id", "source_row")  # #947's identity fields
NEGATIVE_CONTROL = {"liveAlert": False, "liveBaseline": False, "fired": False, "routed": False, "sent": False,
                    "deliveryProof": False, "approvalEvidence": False, "productionEvidence": False}


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _when(label: str, v: Any):
    return None if v in (None, "") else ofe._iso(label, v)


def nearest_rank(sorted_values: list[float], p: int) -> float:
    """Nearest-rank quantile: the ceil(p/100 * n)-th smallest value. Hand-checkable, no interpolation."""
    return sorted_values[max(1, math.ceil(p / 100 * len(sorted_values))) - 1]


def _jobs_by_key(jobs: list[dict[str, Any]]) -> dict[tuple[str, str], list[dict[str, Any]]]:
    """(canonical '<provider>:<token>', source_job_id) -> job rows; #971's exact, lowercased source_id match."""
    out: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for j in jobs:
        sid, src = str(j.get("source_id") or "").lower(), str(j.get("source") or "").lower()
        if sid.split(":", 1)[0] == src and j.get("source_job_id") is not None:
            out.setdefault((sid, str(j["source_job_id"])), []).append(j)
    return out


def _seen_by_source(seen_rows: list[dict[str, Any]]) -> dict[str, list[tuple[str, str]]]:
    """canonical source -> [(at, jobKey)]. The board is the jobKey prefix, as #970 builds it for every provider."""
    out: dict[str, list[tuple[str, str]]] = {}
    for r in seen_rows:
        prov, pl = r["provisional"], r["payload"]
        provider, key = str(prov["source"]).lower(), str(prov["jobKey"])
        token = key.split(":", 1)[0] if ":" in key else key.rsplit("-", 1)[0]  # greenhouse keys are '<token>-<id>'
        out.setdefault(f"{provider}:{token.lower()}", []).append((pl["at"], key))
    return out


def _record(kind: str, source: str, value: Any, reason: str, evidence: Any) -> dict[str, Any]:
    provider, token = source.split(":", 1)
    ident = {"board_key": source, "provider": provider, "token": token, "shard_id": None, "source_row": None}
    ev = _sha(evidence)
    return {"alert_id": "am-" + _sha([kind, source, reason, ev])[:12], "kind": kind, "severity": None, "reason": reason,
            "source_identity": ident, "evidence_hash": ev, "event_evidence_hash": None, "value": value,
            "threshold": THRESHOLDS[kind], "would_notify": None, "sent": False}


def duplicate_repost(source: str, seen: list[tuple[str, str]], jobs: dict) -> dict[str, Any]:
    latest = max(at for at, _ in seen)
    keys = sorted({k for at, k in seen if at == latest})
    latest_dt = ofe._iso("at", latest)
    dup = dup_unknown = repost = repost_unknown = union = 0
    for k in keys:
        rows = jobs.get((source, k), [])
        firsts = [_when("first_seen_at", r.get("first_seen_at")) for r in rows]
        is_dup = any(f is not None and f < latest_dt for f in firsts)
        if is_dup:
            dup += 1
        elif None in firsts:
            dup_unknown += 1  # a known row with no first_seen_at: unknown, never a duplicate
        flags = [r.get("repost") for r in rows]
        is_repost = True in flags  # only an explicit repost: true counts
        if is_repost:
            repost += 1
        elif not rows or any(f not in (True, False) for f in flags):
            repost_unknown += 1  # no explicit evidence is unknown, never a repost
        union += is_dup or is_repost
    n = len(keys)
    return {"fetchAt": latest, "seenKeys": n, "duplicates": dup, "duplicateUnknown": dup_unknown,
            "explicitReposts": repost, "repostUnknown": repost_unknown,
            "duplicateRate": round(dup / n, 4) if n else None, "repostRate": round(repost / n, 4) if n else None,
            "duplicateOrRepostRate": round(union / n, 4) if n else None}


def freshness(source: str, seen: list[tuple[str, str]], jobs: dict, now_dt) -> dict[str, Any]:
    first_at: dict[str, str] = {}
    for at, k in seen:
        first_at[k] = min(first_at.get(k, at), at)
    lags, unknown, invalid = [], 0, 0
    for k, at in sorted(first_at.items()):
        posted = {r.get("posted_at") for r in jobs.get((source, k), [])} - {None, ""}
        if len(posted) != 1:
            unknown += 1  # missing or conflicting posted_at: unknown_lag, never clamped to zero
            continue
        p, seen_dt = ofe._iso("posted_at", posted.pop()), ofe._iso("at", at)
        if p > seen_dt or seen_dt > now_dt:
            invalid += 1  # posted after it was seen, or seen after the caller clock
            continue
        lags.append(round((seen_dt - p).total_seconds() / 3600, 4))
    lags.sort()
    q = {f"p{p}": nearest_rank(lags, p) if lags else None for p in QUANTILES}
    return {"measured": len(lags), "unknownLag": unknown, "invalidLag": invalid, "lagHours": q, "method": "nearest-rank"}


def coverage(source: str, jobs: list[dict[str, Any]], expect: dict | None) -> dict[str, Any]:
    rows = [j for j in jobs if str(j.get("source_id") or "").lower() == source and str(j.get("source") or "").lower() == source.split(":", 1)[0]]
    out: dict[str, Any] = {"jobs": len(rows)}
    for dim, field in (("countries", "country"), ("occupations", "occupation")):
        counts = Counter(j.get(field) for j in rows)
        unknown = counts.pop(None, 0) + counts.pop("", 0)
        expected = None if expect is None else expect.get(dim)
        if expected is None:  # no expectation entry: unmeasured, never zero coverage
            out[dim] = {"measured": {}, "unmeasured": dict(sorted(counts.items())), "unknown": unknown}
        else:
            out[dim] = {"measured": {c: counts.get(c, 0) for c in sorted(expected)},
                        "unmeasured": {c: n for c, n in sorted(counts.items()) if c not in expected}, "unknown": unknown}
    return out


def calculate(seen_rows: list[dict[str, Any]], jobs: list[dict[str, Any]], expectations: dict[str, Any], now: str) -> dict[str, Any]:
    """Pure. Same inputs + now -> identical bundle."""
    if expectations.get("contract_version") != EXPECTATIONS_CONTRACT or not isinstance(expectations.get("sources"), dict):
        raise ValueError(f"expectations must be {EXPECTATIONS_CONTRACT} with a sources object")
    now_dt = ofe._iso("now", now)
    by_key, seen = _jobs_by_key(jobs), _seen_by_source(seen_rows)
    exp = {k.lower(): v for k, v in expectations["sources"].items()}
    job_sources = {str(j.get("source_id") or "").lower() for j in jobs if ":" in str(j.get("source_id") or "")}
    per_source, metrics = {}, []
    for src in sorted(set(seen) | job_sources | set(exp)):
        s: dict[str, Any] = {}
        if src in seen:
            s["duplicateRepost"] = duplicate_repost(src, seen[src], by_key)
            s["freshness"] = freshness(src, seen[src], by_key, now_dt)
            d, f = s["duplicateRepost"], s["freshness"]
            metrics.append(_record("duplicate_repost_rate", src, d["duplicateOrRepostRate"],
                                   f"duplicate_or_repost share of {d['seenKeys']} keys in fetch {d['fetchAt']} "
                                   f"({d['duplicateUnknown']} duplicate-unknown, {d['repostUnknown']} repost-unknown)", d))
            metrics.append(_record("freshness_lag", src, f["lagHours"]["p90"],
                                   f"p90 lag hours over {f['measured']} jobs ({f['unknownLag']} unknown, {f['invalidLag']} invalid)", f))
        s["coverage"] = coverage(src, jobs, exp.get(src))
        for dim, kind in (("countries", "coverage_gap_country"), ("occupations", "coverage_gap_occupation")):
            for item, n in s["coverage"][dim]["measured"].items():
                metrics.append(_record(kind, src, n, f"jobs for expected {kind.rsplit('_', 1)[1]} {item}", [src, item, n]))
        per_source[src] = s
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "evidenceBasis": "fixture-derived; not production evidence", **NEGATIVE_CONTROL,
            "thresholds": {k: {"value": v, "meaning": THRESHOLD_MEANING[k], "status": "PROPOSAL"} for k, v in THRESHOLDS.items()},
            "perSource": per_source, "metrics": sorted(metrics, key=lambda m: (m["source_identity"]["board_key"], m["kind"], m["reason"]))}


def summarize(b: dict[str, Any]) -> str:
    lines = [f"# Alert metrics ({b['status']}, {b['contractVersion']})", "",
             f"Clock: {b['now']}. All numbers are {b['evidenceBasis']}. Thresholds are PROPOSALS, echoed and never compared.",
             "Nothing fired, routed or sent. Not a live alert, live baseline, delivery proof or approval.", "",
             "| source | kind | value | proposed threshold | reason |", "|---|---|---|---|---|"]
    lines += [f"| {m['source_identity']['board_key']} | {m['kind']} | {m['value']} | {m['threshold']} | {m['reason']} |" for m in b["metrics"]]
    return "\n".join(lines) + "\n"


def _jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


def run(seen_paths: list[Path], jobs_path: Path, expectations_path: Path, now: str, out_dir: Path) -> dict[str, Any]:
    """Writes exactly alert_metrics_bundle.json and alert_metrics_summary.md into out_dir and nothing else."""
    seen = [r for p in sorted(map(Path, seen_paths), key=str) for r in _jsonl(p)]
    read = lambda p: json.loads(Path(p).read_text(encoding="utf-8"))  # noqa: E731
    jobs = read(jobs_path)
    jobs = jobs.get("jobs") if isinstance(jobs, dict) else jobs
    if not isinstance(jobs, list):
        raise ValueError("jobs fixture must be a list or {jobs: [...]}")
    bundle = calculate(seen, jobs, read(expectations_path), now)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "alert_metrics_bundle.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "alert_metrics_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) alert metric calculators for row 82.")
    ap.add_argument("--seen", action="append", required=True, type=Path, help="#970 seen_events.jsonl; repeatable")
    ap.add_argument("--jobs", required=True, type=Path)
    ap.add_argument("--expectations", required=True, type=Path)
    ap.add_argument("--now", required=True, help="caller clock, ISO timestamp; the only clock used")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run(a.seen, a.jobs, a.expectations, a.now, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
