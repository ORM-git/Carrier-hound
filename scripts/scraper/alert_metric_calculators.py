"""Row 82 offline half, DRY RUN ONLY: alert metric calculators with would_notify flags.

Inputs (all supplied files, each versioned; anything else is refused):
  --stats       #973 fetch_stats_bundle.json   (fetch-stats-offline-v1, status OFFLINE_ONLY)
  --health      #981 source_health_bundle.json (source-health-dry-run-v2, status DRY_RUN_ONLY)
  --jobs        job rows                        (alert-metrics-job-rows-v1)
  --inventory   country x occupation cells      (alert-metrics-coverage-inventory-v1)
  --thresholds  per-metric warn/crit            (alert-metrics-thresholds-v1, status PROPOSAL)
  --now         fixture clock; the only clock (the wall clock is never read)

Counting rules (exact):
  Lookback: a job row counts when 0 <= now - first_seen_at <= thresholds.lookbackDays. A row with no first_seen_at is
    unverifiable; one first seen after the clock is invalid; neither is in any rate.
  Duplicate: within the lookback, rows with the same (source, board, source_job_id); every row after the earliest
    (first_seen_at, then id) is a duplicate.
  Repost: a row in the lookback whose repost_of names the id of another supplied row (at any time). A repost_of that
    names no supplied row is unverifiable, never a repost. No title/company matching is done.
  Rates = count / rows in the lookback, per board and per source (provider). No rows -> null and unverifiable.
  Freshness lag (per source): hours from each board's #973 lastCompleteFetch.finishedAt to the clock, over boards the
    #981 gate measured (healthy or stale). Boards the gate calls unknown or single_response_unverifiable, boards absent
    from #981, and boards with no complete fetch are counted apart, never as zero lag. Quantiles p50/p90/p99 by nearest
    rank (the ceil(p*n/100)-th smallest). A source with no measured board -> null quantiles, unverifiable.
  Coverage: inventory cells {country, occupation, jobs}. jobs 0 -> zero: true (flagged); jobs null -> unverifiable,
    never zero.
  Thresholds: direction "above" crosses when value >= limit; "below" crosses when value < limit. crit is checked
    before warn. would_notify = true when a threshold is crossed, false when none is, null when unverifiable.
    The output names the crossed threshold only: no severity route, recipient or delivery decision.

Owner-gated and NOT claimed here: live baselines, delivery wiring, real alert verification. No apply path, network,
database client or caller in any run path. A metric bundle is never a live baseline, an alert or approval.

  python -m scripts.scraper.alert_metric_calculators --stats S.json --health H.json --jobs J.json \
      --inventory I.json --thresholds T.json --now 2026-12-01T06:00:00Z --out-dir out/
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "alert-metrics-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
CONTRACTS = {"stats": ("fetch-stats-offline-v1", "OFFLINE_ONLY"), "health": ("source-health-dry-run-v2", "DRY_RUN_ONLY"),
             "jobs": ("alert-metrics-job-rows-v1", None), "inventory": ("alert-metrics-coverage-inventory-v1", None),
             "thresholds": ("alert-metrics-thresholds-v1", "PROPOSAL")}
LIVE_FLAGS = ("productionEvidence", "livePersistence", "liveSourceHealth", "liveBaseline")
METRICS = ("duplicate_rate", "repost_rate", "freshness_lag_p90_hours", "coverage_cell_jobs")
GATED_STATES = ("healthy", "stale")  # #981 states with a measured last complete fetch
QUANTILES = (50, 90, 99)
NEGATIVE_CONTROL = {"liveBaseline": False, "alert": False, "fired": False, "routed": False, "sent": False,
                    "deliveryProof": False, "approvalEvidence": False, "productionEvidence": False}


def check_input(name: str, doc: Any) -> dict[str, Any]:
    want, status = CONTRACTS[name]
    if not isinstance(doc, dict) or doc.get("contractVersion") != want:
        raise ValueError(f"{name}: contractVersion must be {want!r}")
    if status and doc.get("status") != status:
        raise ValueError(f"{name}: status must be {status!r}")
    live = [f for f in LIVE_FLAGS if doc.get(f) not in (None, False)]
    if live:
        raise ValueError(f"{name}: live-looking input refused ({', '.join(live)})")
    return doc


def check_thresholds(t: dict[str, Any]) -> dict[str, Any]:
    check_input("thresholds", t)
    days = t.get("lookbackDays")
    if not isinstance(days, int) or isinstance(days, bool) or days <= 0:
        raise ValueError("thresholds: lookbackDays must be a positive integer")
    for m in METRICS:
        e = (t.get("metrics") or {}).get(m)
        if not isinstance(e, dict) or e.get("direction") not in ("above", "below") or not all(
                isinstance(e.get(k), (int, float)) and not isinstance(e.get(k), bool) for k in ("warn", "crit")):
            raise ValueError(f"thresholds: {m} needs direction above|below and numeric warn, crit")
        if (e["direction"] == "above" and e["warn"] > e["crit"]) or (e["direction"] == "below" and e["warn"] < e["crit"]):
            raise ValueError(f"thresholds: {m} warn must be reached before crit")
    return t


def evaluate_threshold(metric: str, value: float | None, t: dict[str, Any]) -> dict[str, Any]:
    e = t["metrics"][metric]
    out = {"metric": metric, "value": value, "direction": e["direction"], "warn": e["warn"], "crit": e["crit"]}
    if value is None:
        return {**out, "status": "unverifiable", "crossedThreshold": None, "would_notify": None}
    crossed = None
    for level in ("crit", "warn"):
        limit = e[level]
        if (e["direction"] == "above" and value >= limit) or (e["direction"] == "below" and value < limit):  # threshold comparison
            crossed = level
            break
    return {**out, "status": "evaluated", "crossedThreshold": crossed, "would_notify": crossed is not None}


def nearest_rank(sorted_values: list[float], p: int) -> float:
    return sorted_values[max(1, -(-p * len(sorted_values) // 100)) - 1]


def _board(r: dict[str, Any]) -> str:
    return f"{str(r.get('source') or '').lower()}:{str(r.get('board') or '').lower()}"


def duplicate_repost(rows: list[dict[str, Any]], now_dt, lookback_days: int) -> dict[str, Any]:
    ids = {str(r.get("id")) for r in rows if r.get("id") is not None}
    groups: dict[str, dict[str, Any]] = {}
    window = []
    for r in rows:
        g = groups.setdefault(_board(r), {"rowsInWindow": 0, "duplicates": 0, "reposts": 0, "repostUnverifiable": 0,
                                          "unverifiableRows": 0, "invalidRows": 0, "outsideWindow": 0})
        if not r.get("first_seen_at"):
            g["unverifiableRows"] += 1
            continue
        first = ofe._iso("first_seen_at", r["first_seen_at"])
        age = (now_dt - first).total_seconds()
        if age < 0:
            g["invalidRows"] += 1
        elif age > lookback_days * 86400:
            g["outsideWindow"] += 1
        else:
            window.append((first, str(r.get("id")), r))
    seen: set[tuple[str, str]] = set()
    for _, _, r in sorted(window, key=lambda x: (x[0], x[1])):
        g = groups[_board(r)]
        g["rowsInWindow"] += 1
        ident = (_board(r), str(r.get("source_job_id")))
        if ident in seen:
            g["duplicates"] += 1
        seen.add(ident)
        ref = r.get("repost_of")
        if ref not in (None, ""):
            if str(ref) in ids and str(ref) != str(r.get("id")):
                g["reposts"] += 1
            else:
                g["repostUnverifiable"] += 1  # names no supplied row: unverifiable, never a repost
    by_source: dict[str, dict[str, Any]] = {}
    for key, g in groups.items():
        s = by_source.setdefault(key.split(":", 1)[0], {k: 0 for k in g})
        for k, v in g.items():
            s[k] += v
    for g in list(groups.values()) + list(by_source.values()):
        n = g["rowsInWindow"]
        g["duplicateRate"] = round(g["duplicates"] / n, 4) if n else None
        g["repostRate"] = round(g["reposts"] / n, 4) if n else None
    return {"byBoard": dict(sorted(groups.items())), "bySource": dict(sorted(by_source.items()))}


def freshness(stats: dict[str, Any], health: dict[str, Any], now_dt) -> dict[str, Any]:
    by_source: dict[str, dict[str, Any]] = {}
    for key, s in sorted(stats["sources"].items()):
        f = by_source.setdefault(key.split(":", 1)[0], {"lagsHours": [], "gatedOut": [], "absentFromHealth": [],
                                                        "noCompleteFetch": [], "invalid": []})
        gate = (health["sources"].get(key) or {}).get("state")
        last = (s.get("lastCompleteFetch") or {}).get("finishedAt")
        if gate is None:
            f["absentFromHealth"].append(key)
        elif gate not in GATED_STATES:
            f["gatedOut"].append(f"{key}={gate}")
        elif not last:
            f["noCompleteFetch"].append(key)
        else:
            lag = (now_dt - ofe._iso("finishedAt", last)).total_seconds() / 3600
            if lag < 0:
                f["invalid"].append(key)  # finished after the clock: never a negative or zero lag
            else:
                f["lagsHours"].append(round(lag, 4))
    for f in by_source.values():
        f["lagsHours"] = sorted(f["lagsHours"])
        f["measuredBoards"] = len(f["lagsHours"])
        f["quantilesHours"] = {f"p{p}": nearest_rank(f["lagsHours"], p) if f["lagsHours"] else None for p in QUANTILES}
    return by_source


def coverage(inventory: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for c in inventory.get("cells") or []:
        jobs = c.get("jobs")
        if jobs is not None and (not isinstance(jobs, int) or isinstance(jobs, bool) or jobs < 0):
            raise ValueError(f"inventory: jobs must be a non-negative integer or null, got {jobs!r}")
        out.append({"country": c.get("country"), "occupation": c.get("occupation"), "jobs": jobs,
                    "zero": jobs == 0, "unverifiable": jobs is None})
    return sorted(out, key=lambda c: (str(c["country"]), str(c["occupation"])))


def calculate(stats, health, jobs, inventory, thresholds, now: str) -> dict[str, Any]:
    """Pure. Same inputs + now -> identical bundle."""
    for name, doc in (("stats", stats), ("health", health), ("jobs", jobs), ("inventory", inventory)):
        check_input(name, doc)
    t = check_thresholds(thresholds)
    now_dt = ofe._iso("now", now)
    dr = duplicate_repost(jobs.get("rows") or [], now_dt, t["lookbackDays"])
    fr = freshness(stats, health, now_dt)
    cov = coverage(inventory)
    evals = []
    for level, groups in (("board", dr["byBoard"]), ("source", dr["bySource"])):
        for subject, g in groups.items():
            for metric, field in (("duplicate_rate", "duplicateRate"), ("repost_rate", "repostRate")):
                evals.append({"subjectLevel": level, "subject": subject, **evaluate_threshold(metric, g[field], t)})
    for subject, f in fr.items():
        evals.append({"subjectLevel": "source", "subject": subject,
                      **evaluate_threshold("freshness_lag_p90_hours", f["quantilesHours"]["p90"], t)})
    for c in cov:
        evals.append({"subjectLevel": "cell", "subject": f"{c['country']}x{c['occupation']}",
                      **evaluate_threshold("coverage_cell_jobs", c["jobs"], t)})
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "evidenceBasis": EVIDENCE_BASIS, **NEGATIVE_CONTROL,
            "inputs": {n: c[0] for n, c in CONTRACTS.items()},
            "lookbackDays": t["lookbackDays"], "thresholds": t["metrics"],
            "duplicateRepost": dr, "freshness": fr, "coverage": cov,
            "evaluations": sorted(evals, key=lambda e: (e["metric"], e["subjectLevel"], e["subject"])),
            "ownerGated": ["live baselines", "delivery wiring", "real alert verification"]}


def summarize(b: dict[str, Any]) -> str:
    lines = [f"# Alert metrics ({b['status']}, {b['contractVersion']})", "",
             f"Clock: {b['now']}. All numbers are {b['evidenceBasis']}. Thresholds are proposals from the thresholds fixture.",
             "would_notify shows what an alert would say; nothing was fired or routed, and no delivery path exists.", "",
             "| metric | level | subject | value | crossed | would_notify |", "|---|---|---|---|---|---|"]
    lines += [f"| {e['metric']} | {e['subjectLevel']} | {e['subject']} | {e['value']} | {e['crossedThreshold'] or '-'} | "
              f"{'unverifiable' if e['would_notify'] is None else str(e['would_notify']).lower()} |" for e in b["evaluations"]]
    lines += ["", "Owner-gated, not claimed here: " + ", ".join(b["ownerGated"]) + "."]
    return "\n".join(lines) + "\n"


def run(paths: dict[str, Path], now: str, out_dir: Path) -> dict[str, Any]:
    """Writes exactly alert_metrics_bundle.json and alert_metrics_summary.md into out_dir and nothing else."""
    docs = {k: json.loads(Path(p).read_text(encoding="utf-8")) for k, p in paths.items()}
    bundle = calculate(docs["stats"], docs["health"], docs["jobs"], docs["inventory"], docs["thresholds"], now)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "alert_metrics_bundle.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "alert_metrics_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) alert metric calculators for row 82.")
    for name in CONTRACTS:
        ap.add_argument(f"--{name}", required=True, type=Path)
    ap.add_argument("--now", required=True, help="fixture clock, ISO timestamp; the only clock used")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run({n: getattr(a, n) for n in CONTRACTS}, a.now, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
