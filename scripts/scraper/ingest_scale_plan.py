"""Offline ingest scale-and-health planner (checklist rows 46, 81, 82). Zero network, no registry, workflow,
database or alert write. Writes one plan file to --out-dir.

  python -m scripts.scraper.ingest_scale_plan --waves out/vbp/wave_001.json --registry data/ats-company-registry.json \
      --health health.json --fetch-events fetch_events.json --arrivals arrivals.json --provider-policy policy.json \
      --reference-time 2026-11-30T12:00:00+00:00 --shard-size 50 --out-dir out/isp

Inputs are the verified-board proposal waves emitted by verified_board_pipeline (#933, exact record fields), a
registry fixture, a per-board health fixture (#895 state vocabulary), expected fetch-event evidence and job
arrivals (kept as separate metrics), provider policy and the shard/retry policy. Output: a deterministic shard plan,
per-board outcomes with cleanup safety, and alert evidence that is never sent. See
docs/proposed/ingest_scale_plan_schema.md. Fetch-event persistence (row 78) is not implemented here.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import verified_board_pipeline as vbp
from scripts.scraper.run_ingestion import PARTIAL_COVERAGE_SOURCES

CONTRACT_VERSION = "ingest-scale-plan-v1"
# engine.fetch_layer1_seed passes `conditional` only to these fetchers (fetch_greenhouse / fetch_lever / fetch_ashby).
CONDITIONAL_CAPABLE = frozenset({"greenhouse", "lever", "ashby"})
DEFAULT_POLICY = {"shard_size": 50, "stale_after_hours": 72, "freshness_lag_hours": 48, "duplicate_rate_threshold": 0.3,
                  "expected_countries": [], "expected_occupations": [], "completed_shards": []}
_STATE = {"complete": "completed", "incomplete": "incomplete", "not_found_warning": "warning", "rate_limited": "deferred",
          "timeout": "failed", "malformed_payload": "failed", "server_error": "failed", "http_error": "failed",
          "no_fetch_evidence": "unknown"}
_DOWN = {"timeout", "malformed_payload", "server_error", "http_error"}


class PlanError(ValueError):
    pass


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _time(v: Any, what: str) -> datetime:
    try:
        t = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        raise PlanError(f"{what} {v!r} is not an ISO timestamp") from None
    if t.tzinfo is None:
        raise PlanError(f"{what} {v!r} has no timezone")
    return t


def _int(v: Any) -> int | None:
    return v if type(v) is int and v >= 0 else None


def conditional_get(provider: str, provider_policy: dict) -> dict:
    """On only when the fetcher supports it AND the provider fixture states support with evidence."""
    pol = provider_policy.get(provider) if isinstance(provider_policy.get(provider), dict) else None
    if provider not in CONDITIONAL_CAPABLE:
        return {"enabled": False, "reason": "fetcher_has_no_conditional_get"}
    if pol is None or (pol.get("conditional_get") is True and not str(pol.get("evidence") or "").strip()):
        return {"enabled": False, "reason": "no_provider_evidence"}
    if pol.get("conditional_get") is not True:
        return {"enabled": False, "reason": "provider_policy_not_supported"}
    return {"enabled": True, "evidence": pol["evidence"]}


def board_outcome(board_key: str, provider: str, events: list[dict], retry_policy: dict = vbp.RETRY_POLICY) -> dict:
    """One board's latest fetch event -> outcome. Isolated: never reads another board's events."""
    e = max(events, key=lambda x: str(x.get("fetch_started_at") or "")) if events else None
    out = {"board_key": board_key, "provider": provider, "source": e.get("source") if e else None,
           "complete_board": e.get("complete_board") if e else None, "rows_seen": _int(e.get("rows_seen")) if e else None,
           "rows_valid": _int(e.get("rows_valid")) if e else None, "schema_mapping_version": e.get("schema_mapping_version") if e else None,
           "retry": {"retry": False, "cooldown_seconds": None}}
    status = e.get("page_status") if e else None
    if e is None:
        kind, reason = "no_fetch_evidence", "no_fetch_evidence"
    elif status == 404:
        kind, reason = "not_found_warning", "not_found_warning"
    elif status == 429:
        kind, reason = "rate_limited", "rate_limited"
        out["retry"] = {"retry": True, "cooldown_seconds": retry_policy["cooldown_seconds_after_429"]}
    elif status == "timeout":
        kind, reason = "timeout", "timeout"
        out["retry"] = {"retry": True, "cooldown_seconds": retry_policy["base_delay_seconds"]}
    elif status == "malformed":
        kind, reason = "malformed_payload", "malformed_payload"
    elif type(status) is int and status >= 500:
        kind, reason = "server_error", "server_error"
        out["retry"] = {"retry": True, "cooldown_seconds": retry_policy["base_delay_seconds"]}
    elif status != 200:
        kind, reason = "http_error", f"http_{status}"
    elif e.get("complete_board") is not True:
        kind, reason = "incomplete", "partial_board"
    elif not isinstance(out["schema_mapping_version"], str) or not out["schema_mapping_version"].strip():
        kind, reason = "incomplete", "missing_schema_mapping_version"
    elif out["rows_seen"] is None or out["rows_valid"] is None or out["rows_valid"] > out["rows_seen"]:
        kind, reason = "incomplete", "invalid_row_counts"
    else:
        kind, reason = "complete", None
    # Cleanup safety: only a complete, full-coverage, non-empty board may authorize expiry for itself.
    if kind != "complete":
        cleanup, why = False, reason
    elif provider in PARTIAL_COVERAGE_SOURCES:
        cleanup, why = False, "partial_coverage_provider"
    elif out["rows_seen"] == 0:
        cleanup, why = False, "empty_board_needs_review"
    else:
        cleanup, why = True, "complete_board_full_coverage"
    return {**out, "outcome": kind, "state": _STATE[kind], "reason": reason, "cleanup_authorized": cleanup, "cleanup_reason": why}


def plan_ingest(waves: list[dict], *, registry: list[dict], health: dict, fetch_events: list[dict], arrivals: list[dict],
                provider_policy: dict, policy: dict) -> dict:
    pol = {**DEFAULT_POLICY, "retry": vbp.RETRY_POLICY, **policy}
    now = _time(pol.get("reference_time"), "reference_time")
    size = pol["shard_size"]
    if type(size) is not int or size < 1:
        raise PlanError("shard_size must be a positive integer")
    registered = {f"{r.get('ats')}:{r.get('token')}".casefold() for r in registry if isinstance(r, dict) and r.get("ats") and r.get("token")}

    planned: list[dict] = []
    unplanned: list[dict] = []
    seen: set[str] = set()
    for w in sorted(waves, key=lambda x: x.get("wave") or 0):
        for rec in w.get("records") or []:
            key = rec.get("board_id").casefold() if isinstance(rec.get("board_id"), str) else None
            problem = ("contract_version_mismatch" if rec.get("contract_version") != vbp.CONTRACT_VERSION else
                       "not_verified" if rec.get("status") != "verified" else
                       "missing_board_id" if not key or not rec.get("provider") or not rec.get("token") else
                       "missing_evidence_hash" if not rec.get("evidence_hash") else None)
            if problem:
                unplanned.append({"board_key": key, "state": "unknown", "reason": problem, "source_row": rec.get("source_row")})
            elif key in registered:
                unplanned.append({"board_key": key, "state": "already_registered", "reason": "already_in_registry", "source_row": rec.get("source_row")})
            elif key in seen:
                unplanned.append({"board_key": key, "state": "unknown", "reason": "duplicate_proposal", "source_row": rec.get("source_row")})
            else:
                seen.add(key)
                planned.append({"rec": rec, "key": key, "wave": w.get("wave")})

    planned.sort(key=lambda p: (p["rec"]["provider"], p["key"]))
    shards, entries = [], []
    by_provider: dict[str, list[dict]] = {}
    for p in planned:
        by_provider.setdefault(p["rec"]["provider"], []).append(p)
    for provider in sorted(by_provider):
        group = by_provider[provider]
        for i in range(0, len(group), size):
            chunk = group[i:i + size]
            sid = f"{provider}-{i // size + 1:03d}-{_sha([c['key'] for c in chunk])[:10]}"
            shards.append({"shard_id": sid, "provider": provider, "size": len(chunk), "board_keys": [c["key"] for c in chunk]})
            for c in chunk:
                rec = c["rec"]
                pp = provider_policy.get(provider) if isinstance(provider_policy.get(provider), dict) else {}
                entries.append({"board_key": c["key"], "board_id": rec["board_id"], "provider": provider, "token": rec["token"], "shard_id": sid,
                                "order": len(entries), "reason": "verified_proposal",
                                "health_state": (health.get(c["key"]) or {}).get("state") or "never_seen",
                                "conditional_get": conditional_get(provider, provider_policy), "cadence": pp.get("cadence") or "unchanged",
                                "provenance": {"source_row": rec.get("source_row"), "source_version": rec.get("source_version"),
                                               "company_name": rec.get("company_name"), "evidence_hash": rec["evidence_hash"],
                                               "proposal_contract_version": rec["contract_version"], "wave": c["wave"],
                                               "checked_at": rec.get("checked_at")}})
    ids = [s["shard_id"] for s in shards]
    unknown_done = [s for s in pol["completed_shards"] if s not in ids]
    if unknown_done:
        raise PlanError(f"completed_shards not in this plan: {unknown_done}")

    events_by: dict[str, list[dict]] = {}
    for e in fetch_events:
        if isinstance(e, dict) and isinstance(e.get("board_key"), str):
            events_by.setdefault(e["board_key"].casefold(), []).append(e)
    arrivals_by = {a["board_key"].casefold(): a for a in arrivals if isinstance(a, dict) and isinstance(a.get("board_key"), str)}
    keys = sorted({*(e["board_key"] for e in entries), *events_by, *arrivals_by})
    outcomes = [board_outcome(k, k.split(":", 1)[0], events_by.get(k, []), pol["retry"]) for k in keys]

    alerts = []

    def alert(kind, subject, severity, value, threshold, evidence):
        alerts.append({"kind": kind, "subject": subject, "severity": severity, "value": value, "threshold": threshold,
                       "evidence": evidence, "sent": False})

    for o in outcomes:
        if o["outcome"] in _DOWN:
            alert("source_down", o["board_key"], "error", o["outcome"], None, {"reason": o["reason"]})
        elif o["outcome"] == "not_found_warning":
            alert("board_not_found", o["board_key"], "warning", 404, None, {"reason": "404 from the board; warning only"})
    for k in sorted(health):
        last = (health[k] or {}).get("last_success_at")
        if last:
            age = (now - _time(last, f"{k} last_success_at")).total_seconds() / 3600
            if age > pol["stale_after_hours"]:
                alert("stale", k, "warning", round(age, 2), pol["stale_after_hours"], {"last_success_at": last})
    countries, occupations = set(), set()
    for k in sorted(arrivals_by):
        a = arrivals_by[k]
        new, rep, dup = (_int(a.get(f)) or 0 for f in ("new_jobs", "reposts", "duplicates"))
        if new + rep + dup and (rep + dup) / (new + rep + dup) > pol["duplicate_rate_threshold"]:
            alert("duplicate_repost_rate", k, "warning", round((rep + dup) / (new + rep + dup), 4), pol["duplicate_rate_threshold"],
                  {"new_jobs": new, "reposts": rep, "duplicates": dup})
        if a.get("latest_posted_at"):
            lag = (now - _time(a["latest_posted_at"], f"{k} latest_posted_at")).total_seconds() / 3600
            if lag > pol["freshness_lag_hours"]:
                alert("freshness_lag", k, "warning", round(lag, 2), pol["freshness_lag_hours"], {"latest_posted_at": a["latest_posted_at"]})
        countries.update(a.get("countries") or [])
        occupations.update(a.get("occupations") or [])
    for kind, expected, observed in (("coverage_gap_country", pol["expected_countries"], countries),
                                     ("coverage_gap_occupation", pol["expected_occupations"], occupations)):
        missing = sorted(set(expected) - observed)
        if missing:
            alert(kind, "all_boards", "warning", missing, sorted(expected), {"observed": sorted(observed)})

    with_events = [o for o in outcomes if o["board_key"] in events_by]
    return {
        "contract_version": CONTRACT_VERSION, "proposal_contract_version": vbp.CONTRACT_VERSION, "policy": pol,
        "requests_made": 0, "alerts_sent": False, "enabled": False,
        "note": "Plan only: no board is enabled, no request made, no alert sent, no registry or workflow change.",
        "shards": shards, "remaining_shards": [s for s in ids if s not in pol["completed_shards"]], "entries": entries,
        "unplanned": unplanned, "board_outcomes": outcomes,
        "fetch_metrics": {"boards_with_events": len(with_events), "boards_complete": sum(o["outcome"] == "complete" for o in with_events),
                          "rows_seen": sum(o["rows_seen"] or 0 for o in with_events), "rows_valid": sum(o["rows_valid"] or 0 for o in with_events)},
        "arrival_metrics": {"boards_with_arrivals": len(arrivals_by), **{f: sum(_int(a.get(f)) or 0 for a in arrivals_by.values())
                                                                         for f in ("new_jobs", "reposts", "duplicates")}},
        "alerts": sorted(alerts, key=lambda a: (a["kind"], a["subject"])),
    }


def write_plan(result: dict, out_dir: Path) -> Path:
    target = Path(out_dir).resolve()
    for bad in vbp.FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise PlanError(f"refusing to write into {bad}: plans never go to the registry or workflows")
    target.mkdir(parents=True, exist_ok=True)
    path = target / "ingest_scale_plan.json"
    path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path


def _load(path: Path | None, default: Any) -> Any:
    return json.loads(path.read_text(encoding="utf-8")) if path else default


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--waves", nargs="+", required=True, type=Path)
    a.add_argument("--registry", type=Path)
    a.add_argument("--health", type=Path)
    a.add_argument("--fetch-events", type=Path)
    a.add_argument("--arrivals", type=Path)
    a.add_argument("--provider-policy", type=Path)
    a.add_argument("--reference-time", required=True)
    a.add_argument("--shard-size", type=int, default=DEFAULT_POLICY["shard_size"])
    a.add_argument("--completed-shards", nargs="*", default=[])
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        result = plan_ingest([_load(p, {}) for p in args.waves], registry=_load(args.registry, []), health=_load(args.health, {}),
                             fetch_events=_load(args.fetch_events, []), arrivals=_load(args.arrivals, []),
                             provider_policy=_load(args.provider_policy, {}),
                             policy={"reference_time": args.reference_time, "shard_size": args.shard_size, "completed_shards": args.completed_shards})
        write_plan(result, args.out_dir)
    except (PlanError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({"shards": len(result["shards"]), "entries": len(result["entries"]), "unplanned": len(result["unplanned"]),
                      "alerts": len(result["alerts"])}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
