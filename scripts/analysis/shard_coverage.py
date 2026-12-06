"""Shard coverage (86-TASK 7). OFFLINE, read-only. `now` is always passed in; the wall clock is never read.

Expected: the scheduled ingest's shard plan, derived exactly as scripts/ingest.ts does it, from repo files only:
  - total shards: `--total-shards N` in .github/workflows/ingest.yml (read, never modified)
  - boards: scripts/config/companies-scheduled.json, enabled only, stable-sorted ATS-tier first (ingest.ts ATS_TYPES)
  - board i of that list belongs to shard i % N
Fetched: `ingest_runs`-shaped rows (fixtures, or a later export): {finished_at, coverage: {cycle_id, shard_id,
expected_shards}, per_source_counts: {<source id>: n, ...}}.
Status per shard at `now`: present (latest run within stale_after_hours), stale (older), missing (no run).
Evidence per shard: boards expected, boards seen in its latest run, jobs written, age hours, runs seen.

Not #895 (per-SOURCE freshness from jobs.last_seen_at): this is per-SHARD run coverage of the schedule.
Usage: python -m scripts.analysis.shard_coverage --runs <ingest_runs.json> --now <ISO8601>
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
WORKFLOW = REPO / ".github" / "workflows" / "ingest.yml"
SCHEDULED = REPO / "scripts" / "config" / "companies-scheduled.json"
INGEST_TS = REPO / "scripts" / "ingest.ts"
# Cron is every 4h; one missed cycle is tolerated before "stale" (proposal value, not owner-approved).
CONFIG = {"stale_after_hours": 8.0}


def total_shards(workflow_text: str) -> int:
    found = {int(n) for n in re.findall(r"--total-shards\s+(\d+)", workflow_text)}
    if len(found) != 1:
        raise ValueError(f"expected one --total-shards value in ingest.yml, found {sorted(found)}")
    return found.pop()


def ats_types(ingest_ts_text: str) -> set[str]:
    m = re.search(r"const ATS_TYPES = new Set\(\[([^\]]*)\]\)", ingest_ts_text)
    if not m:
        raise ValueError("ATS_TYPES not found in scripts/ingest.ts")
    return {a or b for a, b in re.findall(r"'([^']+)'|\"([^\"]+)\"", m.group(1))}


def shard_plan(boards: list[dict], shards: int, ats: set[str]) -> dict[int, list[str]]:
    enabled = [b for b in boards if b.get("enabled")]
    ordered = sorted(enabled, key=lambda b: 0 if str(b.get("type", "")).lower() in ats else 1)  # stable, like Array.sort
    plan: dict[int, list[str]] = {s: [] for s in range(shards)}
    for i, b in enumerate(ordered):
        plan[i % shards].append(b["id"])
    return plan


def parse_ts(v: str) -> datetime:
    return datetime.fromisoformat(v.replace("Z", "+00:00"))


def evaluate(plan: dict[int, list[str]], runs: list[dict], now: datetime, config: dict = CONFIG) -> dict:
    by_shard: dict[int, list[dict]] = {}
    skipped = []
    for r in runs:
        cov = r.get("coverage") or (r.get("per_source_counts") or {}).get("coverage") or {}
        shard, fin = cov.get("shard_id"), r.get("finished_at")
        if shard is None or not fin:
            skipped.append({"run": r.get("id"), "reason": "no shard_id or finished_at"})
            continue
        if cov.get("expected_shards") not in (None, len(plan)):
            skipped.append({"run": r.get("id"), "reason": f"expected_shards {cov.get('expected_shards')} != plan {len(plan)}"})
            continue
        if parse_ts(fin) > now:
            skipped.append({"run": r.get("id"), "reason": "finished after now"})
            continue
        by_shard.setdefault(int(shard), []).append(r)

    shards = []
    for s, expected in sorted(plan.items()):
        runs_s = sorted(by_shard.get(s, []), key=lambda r: parse_ts(r["finished_at"]))
        ev = {"boards_expected": len(expected), "runs_seen": len(runs_s)}
        if not runs_s:
            shards.append({"shard": s, "status": "missing", "evidence": ev, "missing_boards": expected[:20]})
            continue
        latest = runs_s[-1]
        counts = {k: v for k, v in (latest.get("per_source_counts") or {}).items() if k != "coverage"}
        seen = [b for b in expected if b in counts]
        age = (now - parse_ts(latest["finished_at"])).total_seconds() / 3600
        ev.update(boards_seen=len(seen), jobs_written=int(sum(v for v in counts.values() if isinstance(v, (int, float)))),
                  age_hours=round(age, 2))
        status = "present" if age <= config["stale_after_hours"] else "stale"
        shards.append({"shard": s, "status": status, "evidence": ev, "last_finished_at": latest["finished_at"],
                       "missing_boards": [b for b in expected if b not in counts][:20]})
    totals = {k: sum(1 for x in shards if x["status"] == k) for k in ("present", "stale", "missing")}
    return {"now": now.isoformat(), "total_shards": len(plan), "threshold": dict(config), "totals": totals,
            "shards": shards, "skipped": skipped}


def load_plan(root: Path = REPO) -> dict[int, list[str]]:
    return shard_plan(json.loads((root / SCHEDULED.relative_to(REPO)).read_text(encoding="utf-8")),
                      total_shards((root / WORKFLOW.relative_to(REPO)).read_text(encoding="utf-8")),
                      ats_types((root / INGEST_TS.relative_to(REPO)).read_text(encoding="utf-8")))


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", required=True)
    ap.add_argument("--now", required=True)
    a = ap.parse_args(argv)
    runs = json.loads(Path(a.runs).read_text(encoding="utf-8"))
    print(json.dumps(evaluate(load_plan(), runs if isinstance(runs, list) else runs["runs"], parse_ts(a.now)), indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
