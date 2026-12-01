"""Row 46 offline half, DRY RUN ONLY: per-source health from supplied source_fetch_state-shaped rows (or a #973 stats
bundle) against a caller clock and a proposed staleness window, plus missing-shard flags over a #937 shard plan.
No alert firing, routing or delivery (row 82 metrics and #947 routing are the alert path), no apply path, network or
database client, and no caller in any run path. A health state is never live source health, a baseline, an alert,
delivery proof or approval.

  python -m scripts.scraper.source_health_evaluator --state-rows rows.json --shard-plan ingest_scale_plan.json \
      --now 2026-12-01T06:00:00Z --out-dir out/
  python -m scripts.scraper.source_health_evaluator --stats-bundle fetch_stats_bundle.json --shard-plan ... (#973 input)
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "source-health-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
PLAN_CONTRACT = "ingest-scale-plan-v1"  # #937
STATS_CONTRACT = "fetch-stats-offline-v1"  # #973
STALENESS_WINDOW_HOURS = 72  # PROPOSAL, not policy (same value as #937's stale_after_hours); not overridable here
# shortcut: the source_fetch_state migration text was not available in any reachable ref, so these are the only
# columns read, by ASSUMED name; every other column is ignored. Re-map once the owner confirms the real migration.
STATE_COLUMNS = {"source_id": "'<provider>:<token>'", "last_complete_fetch_at": "ISO timestamp or null",
                 "last_completeness_reason": "optional; completeness reason of that fetch"}
STATES = ("healthy", "stale", "never_complete", "unknown", "single_response_unverifiable")
NEGATIVE_CONTROL = {"liveSourceHealth": False, "liveBaseline": False, "alert": False, "fired": False, "routed": False,
                    "sent": False, "deliveryProof": False, "approvalEvidence": False, "productionEvidence": False}


def state_rows_from_stats(bundle: dict[str, Any]) -> list[dict[str, Any]]:
    """#973 bundle -> state-row shape. lastCompleteFetch is already provider-proven only in #973."""
    if bundle.get("contractVersion") != STATS_CONTRACT or bundle.get("status") != "OFFLINE_ONLY":
        raise ValueError(f"stats bundle must be {STATS_CONTRACT} with status OFFLINE_ONLY")
    return [{"source_id": key, "last_complete_fetch_at": (s.get("lastCompleteFetch") or {}).get("finishedAt"),
             "last_completeness_reason": ofe.PROVIDER_PROVEN_REASON if s.get("lastCompleteFetch") else None}
            for key, s in sorted(bundle["sources"].items())]


def load_plan(plan: dict[str, Any]) -> list[dict[str, Any]]:
    if plan.get("contract_version") != PLAN_CONTRACT or not isinstance(plan.get("shards"), list):
        raise ValueError(f"shard plan must be {PLAN_CONTRACT} with a shards list")
    for s in plan["shards"]:
        if not s.get("shard_id") or not isinstance(s.get("board_keys"), list):
            raise ValueError(f"shard entry needs shard_id and board_keys: {s!r}")
    return plan["shards"]


def evaluate_source(key: str, row: dict[str, Any] | None, now_dt) -> dict[str, Any]:
    provider = key.split(":", 1)[0]
    spec = ofe.PROVIDERS.get(provider)
    base = {"provider": provider, "lastCompleteFetchAt": None, "ageHours": None}
    reason_col = (row or {}).get("last_completeness_reason")
    # Single-response providers never prove completeness, whatever their row says.
    if spec and spec.get("single_response") or reason_col == "single_response_source":
        return {**base, "state": "single_response_unverifiable", "reason": "single_response_source: completeness unprovable",
                "hasStateRow": row is not None}
    if row is None:
        return {**base, "state": "unknown", "reason": "no_state_row", "hasStateRow": False}
    if spec is None or spec.get("unsampled"):
        return {**base, "state": "unknown", "reason": f"unsampled_or_unknown_provider: {provider}", "hasStateRow": True}
    at = row.get("last_complete_fetch_at")
    if at in (None, ""):
        return {**base, "state": "never_complete", "reason": "no complete fetch recorded", "hasStateRow": True}
    try:
        at_dt = ofe._iso("last_complete_fetch_at", at)
    except ValueError:
        return {**base, "state": "unknown", "reason": "unparseable last_complete_fetch_at", "hasStateRow": True}
    age = (now_dt - at_dt).total_seconds() / 3600
    if age < 0:
        return {**base, "lastCompleteFetchAt": at, "state": "unknown", "reason": "last complete fetch is after the caller clock",
                "hasStateRow": True}
    state = "healthy" if age <= STALENESS_WINDOW_HOURS else "stale"
    return {**base, "lastCompleteFetchAt": at, "ageHours": round(age, 4), "state": state, "hasStateRow": True,
            "reason": f"last complete fetch {age:.2f}h ago {'<=' if state == 'healthy' else '>'} {STALENESS_WINDOW_HOURS}h window"}


def evaluate(rows: list[dict[str, Any]], plan: dict[str, Any], now: str) -> dict[str, Any]:
    """Pure. Same rows + plan + now -> identical bundle."""
    now_dt = ofe._iso("now", now)
    shards = load_plan(plan)
    by_key: dict[str, dict[str, Any]] = {}
    malformed, duplicates = [], []
    for r in rows:
        key = str((r or {}).get("source_id") or "").lower()
        if ":" not in key:
            malformed.append(r)  # unusable row: counted, never matched to a source
        elif key in by_key:
            duplicates.append(key)
        else:
            by_key[key] = r
    for key in set(duplicates):
        by_key.pop(key)  # two rows for one source: no row is trusted, so the source is unknown
    planned = sorted({str(k).lower() for s in shards for k in s["board_keys"]})
    sources = {k: evaluate_source(k, by_key.get(k), now_dt) for k in sorted(set(planned) | set(by_key))}
    for key in set(duplicates):
        if sources[key]["state"] != "single_response_unverifiable":
            sources[key].update(state="unknown", reason="duplicate_state_rows")
    flags = []
    for s in sorted(shards, key=lambda x: x["shard_id"]):
        members = {k.lower(): sources[k.lower()]["state"] for k in s["board_keys"]}
        healthy = sum(1 for st in members.values() if st == "healthy")
        if healthy:
            continue
        unverifiable = all(st in ("unknown", "single_response_unverifiable") for st in members.values())
        flags.append({"shard_id": s["shard_id"], "provider": s.get("provider"),
                      "flag": "unverifiable" if unverifiable else "no_healthy_sources",
                      "healthySources": 0, "sources": dict(sorted(members.items()))})
    dup_set = set(duplicates)
    rowless = [k for k in planned if k not in by_key and k not in dup_set]
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "evidenceBasis": "fixture-derived; not production evidence", **NEGATIVE_CONTROL,
            "window": {"stalenessWindowHours": STALENESS_WINDOW_HOURS, "status": "PROPOSAL", "source": "declared constant"},
            "stateColumnsAssumed": STATE_COLUMNS, "planContract": PLAN_CONTRACT,
            "sources": sources,
            "stateCounts": {st: sum(1 for v in sources.values() if v["state"] == st) for st in STATES},
            "shardFlags": flags,
            "coverage": {"plannedSources": len(planned), "plannedWithUsableRow": sum(1 for k in planned if k in by_key),
                         "plannedMissingRow": len(rowless), "missingRowSources": rowless,
                         "plannedUnusableRow": sum(1 for k in planned if k in dup_set),
                         "unplannedRowSources": sorted(k for k in by_key if k not in planned),
                         "malformedRows": len(malformed), "duplicateRowSources": sorted(set(duplicates)),
                         "stateRowsSupplied": len(rows)}}


def summarize(b: dict[str, Any]) -> str:
    c = b["coverage"]
    lines = [f"# Source health ({b['status']}, {b['contractVersion']})", "",
             f"Clock: {b['now']}. Staleness window {b['window']['stalenessWindowHours']}h (PROPOSAL). All states are {b['evidenceBasis']}.",
             "Not live source health, an alert, delivery proof or approval. Nothing fired, routed or sent.", "",
             f"Coverage: {c['plannedWithUsableRow']} of {c['plannedSources']} planned sources have a usable state row; "
             f"{c['plannedMissingRow']} missing; {c['malformedRows']} malformed rows; duplicates: {c['duplicateRowSources'] or 'none'}.", "",
             "| source | state | reason |", "|---|---|---|"]
    lines += [f"| {k} | {s['state']} | {s['reason']} |" for k, s in b["sources"].items()]
    lines += ["", f"## Shards with zero healthy sources ({len(b['shardFlags'])})", ""]
    lines += [f"- {f['shard_id']}: {f['flag']} ({', '.join(f'{k}={v}' for k, v in f['sources'].items())})" for f in b["shardFlags"]] or ["- none"]
    return "\n".join(lines) + "\n"


def run(rows: list[dict[str, Any]], plan_path: Path, now: str, out_dir: Path) -> dict[str, Any]:
    """Writes exactly source_health_bundle.json and source_health_summary.md into out_dir and nothing else."""
    bundle = evaluate(rows, json.loads(Path(plan_path).read_text(encoding="utf-8")), now)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "source_health_bundle.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "source_health_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) source-health and missing-shard evaluator.")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--state-rows", type=Path, help="source_fetch_state-shaped rows: a list or {rows: [...]}")
    src.add_argument("--stats-bundle", type=Path, help="#973 fetch_stats_bundle.json")
    ap.add_argument("--shard-plan", required=True, type=Path, help="#937 ingest_scale_plan.json")
    ap.add_argument("--now", required=True, help="caller clock, ISO timestamp; the only clock used")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    if a.stats_bundle:
        rows = state_rows_from_stats(json.loads(a.stats_bundle.read_text(encoding="utf-8")))
    else:
        doc = json.loads(a.state_rows.read_text(encoding="utf-8"))
        rows = doc.get("rows") if isinstance(doc, dict) else doc
        if not isinstance(rows, list):
            raise ValueError("state rows must be a list or {rows: [...]}")
    sys.stdout.write(summarize(run(rows, a.shard_plan, a.now, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
