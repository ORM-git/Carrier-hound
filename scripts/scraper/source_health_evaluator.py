"""Row 46 offline half, DRY RUN ONLY: per-source health from supplied job_fetch_evidence rows (migration 20261201d) or
a #973 stats bundle, against a caller clock and a proposed staleness window, plus missing-shard flags over a #937
shard plan. source_fetch_state is NOT read: it holds only conditional-GET validators and last job keys, never a
completeness verdict. No alert firing, routing or delivery (row 82 metrics and #947 routing are the alert path), no
apply path, network or database client, and no caller in any run path. A health state is never live source health,
a baseline, an alert, delivery proof or approval.

  python -m scripts.scraper.source_health_evaluator --evidence-rows job_fetch_evidence.json \
      --shard-plan ingest_scale_plan.json --now 2026-12-01T06:00:00Z --out-dir out/
  python -m scripts.scraper.source_health_evaluator --stats-bundle fetch_stats_bundle.json --shard-plan ... (#973 input)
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

CONTRACT_VERSION = "source-health-dry-run-v2"
STATUS = "DRY_RUN_ONLY"
PLAN_CONTRACT = "ingest-scale-plan-v1"  # #937
STATS_CONTRACT = "fetch-stats-offline-v1"  # #973
EVIDENCE_TABLE = "public.job_fetch_evidence (docs/proposed/executable/20261201d_job_fetch_evidence.sql)"
# The 20261201d columns this reads; the rest (id, version, pipeline, pages, ...) are ignored.
EVIDENCE_COLUMNS = ("source", "board", "finished_at", "complete", "completeness_reason")
STALENESS_WINDOW_HOURS = 72  # PROPOSAL, not policy (same value as #937's stale_after_hours); not overridable here
STATES = ("healthy", "stale", "never_complete", "unknown", "single_response_unverifiable")
NEGATIVE_CONTROL = {"liveSourceHealth": False, "liveBaseline": False, "alert": False, "fired": False, "routed": False,
                    "sent": False, "deliveryProof": False, "approvalEvidence": False, "productionEvidence": False}


def summaries_from_evidence(rows: list[dict[str, Any]]) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """job_fetch_evidence rows -> per-source summary keyed '<source>:<board>' lowercased (#971 identity rule)."""
    out: dict[str, dict[str, Any]] = {}
    malformed: list[str] = []
    for i, r in enumerate(rows):
        r = r if isinstance(r, dict) else {}
        source, board = str(r.get("source") or "").strip().lower(), str(r.get("board") or "").strip()
        problem = next((c for c in EVIDENCE_COLUMNS if r.get(c) in (None, "")), None)
        if problem is None and (not board or any(ch in board for ch in ":/ \t")):
            problem = "board_not_bare_token"
        if problem is None and not isinstance(r["complete"], bool):
            problem = "complete_not_boolean"
        if problem is None:
            try:
                at = ofe._iso("finished_at", r["finished_at"])
            except ValueError:
                problem = "unparseable_finished_at"
        if problem:
            malformed.append(f"row {i}: {problem}")  # counted, never matched to a source
            continue
        s = out.setdefault(f"{source}:{board.lower()}", {"rows": 0, "lastProvenComplete": None, "singleResponse": False, "latest": None})
        s["rows"] += 1
        reason = r["completeness_reason"]
        s["singleResponse"] |= reason == "single_response_source"
        if r["complete"] and reason == ofe.PROVIDER_PROVEN_REASON and (s["lastProvenComplete"] is None or at > s["lastProvenComplete"][0]):
            s["lastProvenComplete"] = (at, r["finished_at"])
        if s["latest"] is None or at > s["latest"][0]:
            s["latest"] = (at, r["finished_at"], reason)
    return out, malformed


def summaries_from_stats(bundle: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """#973 bundle -> the same summary. Its lastCompleteFetch is already provider-proven only."""
    if bundle.get("contractVersion") != STATS_CONTRACT or bundle.get("status") != "OFFLINE_ONLY":
        raise ValueError(f"stats bundle must be {STATS_CONTRACT} with status OFFLINE_ONLY")
    out = {}
    for key, s in sorted(bundle["sources"].items()):
        last = (s.get("lastCompleteFetch") or {}).get("finishedAt")
        out[key.lower()] = {"rows": s["fetchCount"], "singleResponse": "single_response_source" in s["completenessReasons"],
                            "lastProvenComplete": (ofe._iso("finishedAt", last), last) if last else None, "latest": None}
    return out


def load_plan(plan: dict[str, Any]) -> list[dict[str, Any]]:
    if plan.get("contract_version") != PLAN_CONTRACT or not isinstance(plan.get("shards"), list):
        raise ValueError(f"shard plan must be {PLAN_CONTRACT} with a shards list")
    for s in plan["shards"]:
        if not s.get("shard_id") or not isinstance(s.get("board_keys"), list):
            raise ValueError(f"shard entry needs shard_id and board_keys: {s!r}")
    return plan["shards"]


def evaluate_source(key: str, s: dict[str, Any] | None, now_dt) -> dict[str, Any]:
    provider = key.split(":", 1)[0]
    spec = ofe.PROVIDERS.get(provider)
    latest = (s or {}).get("latest")
    base = {"provider": provider, "evidenceRows": (s or {}).get("rows", 0), "lastCompleteFetchAt": None, "ageHours": None,
            "latestFetchAt": latest[1] if latest else None, "latestReason": latest[2] if latest else None}
    # Single-response providers never prove completeness, whatever their rows say.
    if spec and spec.get("single_response") or (s or {}).get("singleResponse"):
        return {**base, "state": "single_response_unverifiable", "reason": "single_response_source: completeness unprovable"}
    if not s:
        return {**base, "state": "unknown", "reason": "no_evidence_rows"}
    if spec is None or spec.get("unsampled"):
        return {**base, "state": "unknown", "reason": f"unsampled_or_unknown_provider: {provider}"}
    if s["lastProvenComplete"] is None:
        return {**base, "state": "never_complete", "reason": "no provider-proven complete fetch in the evidence"}
    at_dt, at = s["lastProvenComplete"]
    age = (now_dt - at_dt).total_seconds() / 3600
    if age < 0:
        return {**base, "lastCompleteFetchAt": at, "state": "unknown", "reason": "last complete fetch is after the caller clock"}
    state = "healthy" if age <= STALENESS_WINDOW_HOURS else "stale"
    return {**base, "lastCompleteFetchAt": at, "ageHours": round(age, 4), "state": state,
            "reason": f"last complete fetch {age:.2f}h ago {'<=' if state == 'healthy' else '>'} {STALENESS_WINDOW_HOURS}h window"}


def evaluate(summaries: dict[str, dict[str, Any]], plan: dict[str, Any], now: str, malformed: list[str] | None = None,
             input_kind: str = "job_fetch_evidence") -> dict[str, Any]:
    """Pure. Same summaries + plan + now -> identical bundle."""
    now_dt = ofe._iso("now", now)
    shards = load_plan(plan)
    planned = sorted({str(k).lower() for s in shards for k in s["board_keys"]})
    sources = {k: evaluate_source(k, summaries.get(k), now_dt) for k in sorted(set(planned) | set(summaries))}
    flags = []
    for s in sorted(shards, key=lambda x: x["shard_id"]):
        members = {k.lower(): sources[k.lower()]["state"] for k in s["board_keys"]}
        if any(st == "healthy" for st in members.values()):
            continue
        unverifiable = all(st in ("unknown", "single_response_unverifiable") for st in members.values())
        flags.append({"shard_id": s["shard_id"], "provider": s.get("provider"),
                      "flag": "unverifiable" if unverifiable else "no_healthy_sources",
                      "healthySources": 0, "sources": dict(sorted(members.items()))})
    missing = [k for k in planned if k not in summaries]
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "evidenceBasis": "fixture-derived; not production evidence", **NEGATIVE_CONTROL,
            "window": {"stalenessWindowHours": STALENESS_WINDOW_HOURS, "status": "PROPOSAL", "source": "declared constant"},
            "input": {"kind": input_kind, "table": EVIDENCE_TABLE if input_kind == "job_fetch_evidence" else None,
                      "columnsRead": list(EVIDENCE_COLUMNS) if input_kind == "job_fetch_evidence" else None,
                      "statsContract": STATS_CONTRACT if input_kind == "stats_bundle" else None,
                      "notRead": "source_fetch_state (conditional-GET validators and last job keys only)"},
            "planContract": PLAN_CONTRACT, "sources": sources,
            "stateCounts": {st: sum(1 for v in sources.values() if v["state"] == st) for st in STATES},
            "shardFlags": flags,
            "coverage": {"plannedSources": len(planned), "plannedWithEvidence": len(planned) - len(missing),
                         "plannedMissingEvidence": len(missing), "missingEvidenceSources": missing,
                         "unplannedEvidenceSources": sorted(k for k in summaries if k not in planned),
                         "evidenceRowsUsed": sum(s["rows"] for s in summaries.values()),
                         "malformedRows": len(malformed or []), "malformedDetail": list(malformed or [])}}


def summarize(b: dict[str, Any]) -> str:
    c = b["coverage"]
    lines = [f"# Source health ({b['status']}, {b['contractVersion']})", "",
             f"Clock: {b['now']}. Staleness window {b['window']['stalenessWindowHours']}h (PROPOSAL). Input: {b['input']['kind']}. "
             f"All states are {b['evidenceBasis']}.",
             "Not live source health, an alert, delivery proof or approval. Nothing fired, routed or sent.", "",
             f"Coverage: {c['plannedWithEvidence']} of {c['plannedSources']} planned sources have evidence; "
             f"{c['plannedMissingEvidence']} have none; {c['malformedRows']} malformed rows.", "",
             "| source | state | reason | latest fetch |", "|---|---|---|---|"]
    lines += [f"| {k} | {s['state']} | {s['reason']} | {s['latestFetchAt'] or '-'} {s['latestReason'] or ''} |" for k, s in b["sources"].items()]
    lines += ["", f"## Shards with zero healthy sources ({len(b['shardFlags'])})", ""]
    lines += [f"- {f['shard_id']}: {f['flag']} ({', '.join(f'{k}={v}' for k, v in f['sources'].items())})" for f in b["shardFlags"]] or ["- none"]
    return "\n".join(lines) + "\n"


def run(summaries: dict[str, dict[str, Any]], plan_path: Path, now: str, out_dir: Path, malformed: list[str] | None = None,
        input_kind: str = "job_fetch_evidence") -> dict[str, Any]:
    """Writes exactly source_health_bundle.json and source_health_summary.md into out_dir and nothing else."""
    bundle = evaluate(summaries, json.loads(Path(plan_path).read_text(encoding="utf-8")), now, malformed, input_kind)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "source_health_bundle.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "source_health_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) source-health and missing-shard evaluator.")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--evidence-rows", type=Path, help="job_fetch_evidence rows (20261201d columns): a list or {rows: [...]}")
    src.add_argument("--stats-bundle", type=Path, help="#973 fetch_stats_bundle.json")
    ap.add_argument("--shard-plan", required=True, type=Path, help="#937 ingest_scale_plan.json")
    ap.add_argument("--now", required=True, help="caller clock, ISO timestamp; the only clock used")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    if a.stats_bundle:
        summaries, malformed, kind = summaries_from_stats(json.loads(a.stats_bundle.read_text(encoding="utf-8"))), [], "stats_bundle"
    else:
        doc = json.loads(a.evidence_rows.read_text(encoding="utf-8"))
        rows = doc.get("rows") if isinstance(doc, dict) else doc
        if not isinstance(rows, list):
            raise ValueError("evidence rows must be a list or {rows: [...]}")
        (summaries, malformed), kind = summaries_from_evidence(rows), "job_fetch_evidence"
    sys.stdout.write(summarize(run(summaries, a.shard_plan, a.now, a.out_dir, malformed, kind)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
