"""Offline ingest rollout simulator: replay one proposed registry wave against supplied fetch-event fixtures.

Reads a #945 DRY_RUN_ONLY registry plan, a #937 shard plan, fetch-event and job-arrival fixtures, a caller-supplied
policy (every threshold is required; nothing is defaulted), an owner-approval manifest fixture and a simulated
clock. It reports per-board outcomes, per-shard and per-wave gates, alert records (data only, never sent) and a
rollback review of the rows the registry plan would add. It runs no ingestion, fetches nothing, writes no
registry or workflow, expires/archives nothing and activates nothing. A passing simulation is a rehearsal result,
not proof of live readiness, capacity or owner approval.

  python -m scripts.scraper.ingest_rollout_simulator --registry-plan DRY_RUN_ONLY.plan.json \
      --shard-plan ingest_scale_plan.json --fetch-events events.json [--arrivals arrivals.json] --policy policy.json \
      [--approval approval.json] --clock 2026-12-02T12:00:00Z [--wave-id rdw-001-...] \
      [--checkpoint out/DRY_RUN_ONLY.rollout_checkpoint.json] [--max-boards N] --out-dir out/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper.run_ingestion import PARTIAL_COVERAGE_SOURCES

CONTRACT_VERSION = "ingest-rollout-simulation-v1"
POLICY_CONTRACT = "ingest-rollout-policy-v1"
APPROVAL_CONTRACT = "ingest-rollout-approval-v1"
REGISTRY_PLAN_CONTRACT = "registry-dry-run-v1"   # #945
SHARD_PLAN_CONTRACT = "ingest-scale-plan-v1"      # #937
STATUS = "DRY_RUN_ONLY"
OUTCOMES = ("pass", "warning", "failed", "blocked", "skipped", "conflicting")
GATES = ("continue", "pause", "rollback_review", "blocked")
FIRST_WAVE_CAP, LATER_WAVE_CAP = 200, 1000  # #933/#945 caps, checked not changed
OUTPUT_FILES = {"simulation": "DRY_RUN_ONLY.rollout_simulation.json", "alerts": "DRY_RUN_ONLY.rollout_alerts.json",
                "rollback": "DRY_RUN_ONLY.rollout_rollback_review.json", "checkpoint": "DRY_RUN_ONLY.rollout_checkpoint.json"}
REPO = Path(__file__).resolve().parent.parent.parent
FORBIDDEN_OUT = (REPO / "data", REPO / ".github")
POLICY_KEYS = {"stale_after_hours", "freshness_lag_hours", "duplicate_repost_rate_max", "expected_countries",
               "expected_occupations", "source_down_max_failed_per_shard", "pause_max_warning_ratio",
               "rollback_max_failed_ratio", "alert_targets", "partial_coverage_providers"}


class SimulationError(ValueError):
    pass


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _when(v: Any) -> datetime | None:
    if not isinstance(v, str) or not v.strip():
        return None
    try:
        d = datetime.fromisoformat(v.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _hours(a: datetime, b: datetime) -> float:
    return round((a - b).total_seconds() / 3600, 4)


# ---- input checks -------------------------------------------------------------------------------------

def check_inputs(plan: Any, shard_plan: Any, policy: Any, clock: str) -> datetime:
    if not isinstance(plan, dict) or plan.get("status") != STATUS:
        raise SimulationError(f"registry plan must have top-level status {STATUS}")
    if plan.get("contract_version") != REGISTRY_PLAN_CONTRACT or not isinstance(plan.get("plan_fingerprint"), str):
        raise SimulationError(f"registry plan must be {REGISTRY_PLAN_CONTRACT} with a plan_fingerprint")
    if not isinstance(shard_plan, dict) or shard_plan.get("contract_version") != SHARD_PLAN_CONTRACT \
            or shard_plan.get("alerts_sent") is not False or shard_plan.get("enabled") is not False:
        raise SimulationError(f"shard plan must be {SHARD_PLAN_CONTRACT} with alerts_sent false and enabled false")
    if not isinstance(policy, dict) or policy.get("contract_version") != POLICY_CONTRACT or policy.get("status") != STATUS:
        raise SimulationError(f"policy must be {POLICY_CONTRACT} with status {STATUS}")
    missing = sorted(POLICY_KEYS - set(policy))
    if missing:
        raise SimulationError(f"policy is missing required thresholds: {missing}")
    now = _when(clock)
    if now is None:
        raise SimulationError("clock must be an ISO timestamp supplied by the caller")
    return now


def select_wave(plan: dict, wave_id: str | None) -> tuple[int, dict]:
    waves = plan.get("waves") or []
    for i, w in enumerate(waves):
        if wave_id in (None, w.get("wave_id")):
            expected = FIRST_WAVE_CAP if i == 0 else LATER_WAVE_CAP
            if w.get("cap") != expected or not isinstance(w.get("keys"), list) or len(w["keys"]) > expected:
                raise SimulationError(f"wave {w.get('wave_id')} must have cap {expected} and at most {expected} keys")
            return i + 1, w
    raise SimulationError(f"wave {wave_id!r} not found in the registry plan")


def check_approval(manifest: Any, fingerprint: str, now: datetime) -> dict:
    """approved only for this exact rollout fingerprint inside its window. Extra fields never count."""
    if not isinstance(manifest, dict):
        return {"state": "blocked", "problems": ["approval_manifest_missing"], "ignored_fields": []}
    known = {"contract_version", "scope", "rollout_fingerprint", "approved_by", "approved_at", "expires_at", "approval_ref"}
    problems = []
    if manifest.get("contract_version") != APPROVAL_CONTRACT:
        problems.append("approval_contract_mismatch")
    if manifest.get("scope") != "live_canary_rollout":
        problems.append("approval_scope_not_live_canary_rollout")
    for f in ("approved_by", "approval_ref"):
        if not isinstance(manifest.get(f), str) or not manifest[f].strip():
            problems.append(f"approval_{f}_missing")
    if manifest.get("rollout_fingerprint") != fingerprint:
        problems.append("approval_rollout_fingerprint_mismatch")
    at, until = _when(manifest.get("approved_at")), _when(manifest.get("expires_at"))
    if at is None or until is None:
        problems.append("approval_dates_missing_or_invalid")
    elif not at <= now <= until:
        problems.append("approval_expired_or_not_yet_valid")
    return {"state": "blocked" if problems else "approved_for_owner_canary", "problems": problems,
            "ignored_fields": sorted(set(manifest) - known)}


# ---- board replay ---------------------------------------------------------------------------------------

def build_schedule(plan: dict, shard_plan: dict, wave_keys: list[str]) -> tuple[list[dict], list[dict]]:
    """Boards in deterministic shard order (shard_id, then the shard's board order). Registry adds of this wave that
    no shard holds are appended as blocked; shard boards that are not adds of this wave are skipped."""
    cands = {c.get("key"): c for c in plan.get("candidates") or [] if c.get("kind") == "verified_board_proposal" and c.get("key")}
    wave = set(wave_keys)
    sched, seen = [], set()
    for shard in sorted(shard_plan.get("shards") or [], key=lambda s: s.get("shard_id") or ""):
        for key in shard.get("board_keys") or []:
            c = cands.get(key)
            n = (c or {}).get("normalized", {})
            sched.append({"board_key": key, "shard_id": shard.get("shard_id"), "provider": n.get("provider") or shard.get("provider"),
                          "token": n.get("token"), "source_row": n.get("source_row"), "evidence_hash": n.get("evidence_hash"),
                          "registry_action": (c or {}).get("action"), "in_wave": key in wave})
            seen.add(key)
    unsharded = [k for k in wave_keys if k not in seen]
    for key in unsharded:
        n = cands.get(key, {}).get("normalized", {})
        sched.append({"board_key": key, "shard_id": None, "provider": n.get("provider"), "token": n.get("token"),
                      "source_row": n.get("source_row"), "evidence_hash": n.get("evidence_hash"),
                      "registry_action": cands.get(key, {}).get("action"), "in_wave": True})
    for i, b in enumerate(sched):
        b["order"] = i
    return sched, [cands[k] for k in wave_keys if k in cands]


def _latest(events: list[dict], now: datetime) -> tuple[list[dict], list[dict]]:
    """Events at the newest fetch_started_at not after the clock, plus events ignored as future/undated."""
    dated = [(e, _when(e.get("fetch_started_at"))) for e in events]
    ignored = [e for e, t in dated if t is None or t > now]
    ok = [(e, t) for e, t in dated if t is not None and t <= now]
    if not ok:
        return [], ignored
    newest = max(t for _, t in ok)
    return [e for e, t in ok if t == newest], ignored


def fetch_outcome(ev: dict) -> tuple[str, str, bool]:
    """(outcome, reason, complete) from one fetch event. Only provably complete evidence is complete."""
    st = ev.get("page_status")
    if st == "timeout":
        return "failed", "timeout", False
    if st == "malformed":
        return "failed", "malformed_payload", False
    if type(st) is not int:
        return "failed", "page_status_missing", False
    if st == 404:
        return "warning", "not_found_404", False
    if st == 429:
        return "warning", "rate_limited_429", False
    if st >= 500:
        return "failed", f"server_error_{st}", False
    if st != 200:
        return "failed", f"http_error_{st}", False
    seen, valid = ev.get("rows_seen"), ev.get("rows_valid")
    if ev.get("complete_board") is not True:
        return "warning", "partial_board", False
    if not isinstance(ev.get("schema_mapping_version"), str) or not ev["schema_mapping_version"].strip():
        return "warning", "missing_schema_mapping_version", False
    if type(seen) is not int or type(valid) is not int or seen < 0 or not 0 <= valid <= seen:
        return "warning", "invalid_row_counts", False
    if seen == 0:
        return "warning", "empty_board_not_proof", False
    return "pass", "complete_board", True


def replay_board(b: dict, events: list[dict], arrivals: list[dict], policy: dict, now: datetime) -> dict:
    out = {**b, "outcome": None, "reason": None, "complete_board": False, "cleanup_authorized": False,
           "cleanup_reason": None, "fetch": None, "arrival": None, "breaches": [], "evidence": {"events": [], "ignored_events": []}}

    def done(outcome, reason):
        out.update(outcome=outcome, reason=reason)
        if not out["cleanup_authorized"]:
            out["cleanup_reason"] = out["cleanup_reason"] or reason
        return out

    if not b["in_wave"]:
        return done("skipped", f"not_an_add_in_this_wave (registry_action={b['registry_action']})")
    if b["registry_action"] != "add":
        return done("blocked", f"registry_action_is_{b['registry_action']}")
    if b["shard_id"] is None:
        return done("blocked", "not_in_shard_plan")
    if not all(isinstance(b.get(f), str) and b[f] for f in ("provider", "token", "evidence_hash")):
        return done("blocked", "missing_board_identity")
    latest, ignored = _latest(events, now)
    out["evidence"] = {"events": latest, "ignored_events": ignored}
    if not latest:
        return done("blocked", "no_fetch_evidence")
    if any(e.get("source") != b["board_key"] for e in latest):
        return done("conflicting", "source_identity_mismatch")
    results = {fetch_outcome(e) for e in latest}
    if len(results) > 1:
        return done("conflicting", "contradictory_events_at_same_time")
    outcome, reason, complete = results.pop()
    ev = latest[0]
    out["fetch"] = {k: ev.get(k) for k in ("fetch_started_at", "page_status", "complete_board", "rows_seen", "rows_valid",
                                           "schema_mapping_version", "source")}
    out["complete_board"] = complete
    out["evidence_hash_events"] = _sha(latest)
    breaches = []
    if complete:
        age = _hours(now, _when(ev["fetch_started_at"]))
        if age > policy["stale_after_hours"]:
            breaches.append({"kind": "stale", "value": age, "threshold": policy["stale_after_hours"]})
    arr = [a for a in arrivals if a.get("board_key") == b["board_key"]]
    if arr:
        a = arr[-1]
        total = sum(int(a.get(k) or 0) for k in ("new_jobs", "reposts", "duplicates"))
        rate = round((int(a.get("reposts") or 0) + int(a.get("duplicates") or 0)) / total, 4) if total else 0.0
        out["arrival"] = {"new_jobs": a.get("new_jobs"), "reposts": a.get("reposts"), "duplicates": a.get("duplicates"),
                          "duplicate_repost_rate": rate, "latest_posted_at": a.get("latest_posted_at"),
                          "countries": sorted(a.get("countries") or []), "occupations": sorted(a.get("occupations") or [])}
        if rate > policy["duplicate_repost_rate_max"]:
            breaches.append({"kind": "duplicate_repost_rate", "value": rate, "threshold": policy["duplicate_repost_rate_max"]})
        posted = _when(a.get("latest_posted_at"))
        if posted is not None and _hours(now, posted) > policy["freshness_lag_hours"]:
            breaches.append({"kind": "freshness_lag", "value": _hours(now, posted), "threshold": policy["freshness_lag_hours"]})
    out["breaches"] = breaches
    partial = set(policy["partial_coverage_providers"]) | set(PARTIAL_COVERAGE_SOURCES)  # caller can only add
    if outcome == "pass" and breaches:
        outcome, reason = "warning", "threshold_breach:" + ",".join(x["kind"] for x in breaches)
    if outcome == "pass" and b["provider"] in partial:
        out["cleanup_reason"] = "partial_coverage_provider"
    elif outcome == "pass":
        out["cleanup_authorized"] = True  # would be eligible in a live run; nothing is expired here
    return done(outcome, reason)


# ---- gates, alerts, rollback ----------------------------------------------------------------------------

def shard_gate(boards: list[dict], policy: dict) -> tuple[str, list[str]]:
    n = len(boards)
    failed = sum(b["outcome"] == "failed" for b in boards)
    warned = sum(b["outcome"] in ("warning", "conflicting", "blocked") for b in boards)
    if n and failed / n >= policy["rollback_max_failed_ratio"] and failed:
        return "rollback_review", [f"failed_ratio {failed}/{n} >= {policy['rollback_max_failed_ratio']}"]
    reasons = []
    if failed > policy["source_down_max_failed_per_shard"]:
        reasons.append(f"failed_boards {failed} > {policy['source_down_max_failed_per_shard']}")
    if n and warned / n > policy["pause_max_warning_ratio"]:
        reasons.append(f"warning_ratio {warned}/{n} > {policy['pause_max_warning_ratio']}")
    return ("pause", reasons) if reasons else ("continue", [])


_SEVERITY = {"source_down": "critical", "board_not_found": "warning", "rate_limited": "warning", "incomplete_board": "warning",
             "conflicting_evidence": "warning", "stale": "warning", "duplicate_repost_rate": "warning",
             "freshness_lag": "warning", "coverage_gap_country": "info", "coverage_gap_occupation": "info"}


def _alert(kind, reason, board, value, threshold, policy) -> dict:
    sev = _SEVERITY[kind]
    ident = {k: board.get(k) for k in ("board_key", "provider", "token", "shard_id", "source_row")} if board else None
    body = {"kind": kind, "severity": sev, "reason": reason, "source_identity": ident,
            "evidence_hash": board.get("evidence_hash") if board else None,
            "event_evidence_hash": board.get("evidence_hash_events") if board else None,
            "value": value, "threshold": threshold,
            "would_notify": {"target_type": policy["alert_targets"].get(sev, "none")}, "sent": False}
    return {"alert_id": "ra-" + _sha(body)[:12], **body}


def build_alerts(boards: list[dict], policy: dict) -> list[dict]:
    alerts = []
    for b in boards:
        if b["outcome"] in ("skipped",) or (b["outcome"] == "blocked"):
            continue
        r = b["reason"] or ""
        if b["outcome"] == "failed":
            alerts.append(_alert("source_down", r, b, None, None, policy))
        elif r == "not_found_404":
            alerts.append(_alert("board_not_found", r, b, 404, None, policy))
        elif r == "rate_limited_429":
            alerts.append(_alert("rate_limited", r, b, 429, None, policy))
        elif b["outcome"] == "conflicting":
            alerts.append(_alert("conflicting_evidence", r, b, None, None, policy))
        elif b["outcome"] == "warning" and not r.startswith("threshold_breach"):
            alerts.append(_alert("incomplete_board", r, b, None, None, policy))
        for x in b["breaches"]:
            alerts.append(_alert(x["kind"], f"{x['kind']} {x['value']} > {x['threshold']}", b, x["value"], x["threshold"], policy))
    seen_c = {c for b in boards if b.get("arrival") for c in b["arrival"]["countries"]}
    seen_o = {o for b in boards if b.get("arrival") for o in b["arrival"]["occupations"]}
    for c in sorted(set(policy["expected_countries"]) - seen_c):
        alerts.append(_alert("coverage_gap_country", f"no arrivals for expected country {c}", None, c, None, policy))
    for o in sorted(set(policy["expected_occupations"]) - seen_o):
        alerts.append(_alert("coverage_gap_occupation", f"no arrivals for expected occupation {o}", None, o, None, policy))
    return alerts


def rollback_review(plan: dict, wave_cands: list[dict], boards: list[dict], wave_gate_if_approved: str | None) -> dict:
    by_key = {b["board_key"]: b for b in boards}
    rows = []
    for c in sorted((c for c in wave_cands if c.get("action") == "add"), key=lambda c: c["key"]):
        n, b = c["normalized"], by_key.get(c["key"], {})
        rows.append({"id": f"{n['provider']}-{n['token']}", "ats": n["provider"], "token": n["token"],
                     "source_row": n.get("source_row"), "evidence_hash": n.get("evidence_hash"),
                     "shard_id": b.get("shard_id"), "board_outcome": b.get("outcome"), "board_reason": b.get("reason"),
                     "review": "review_removal" if b.get("outcome") in ("failed", "conflicting") or wave_gate_if_approved == "rollback_review"
                     else "keep_pending_owner_review"})
    return {"status": STATUS, "contract_version": CONTRACT_VERSION, "registry_plan_fingerprint": plan["plan_fingerprint"],
            "scope": "rows_added_by_input_registry_dry_run_plan_only", "command": None,
            "note": "Review data only. No rollback command is generated and nothing in production is touched.", "rows": rows}


# ---- run ------------------------------------------------------------------------------------------------

def simulate(plan: Any, shard_plan: Any, events: list, policy: Any, clock: str, arrivals: list | None = None,
             approval: Any = None, wave_id: str | None = None, checkpoint: dict | None = None,
             max_boards: int | None = None) -> dict:
    now = check_inputs(plan, shard_plan, policy, clock)
    wave_no, wave = select_wave(plan, wave_id)
    schedule, wave_cands = build_schedule(plan, shard_plan, wave["keys"])
    arrivals = list(arrivals or [])
    if not isinstance(events, list) or not isinstance(arrivals, list):
        raise SimulationError("fetch events and arrivals must be JSON lists")
    by_board: dict[str, list[dict]] = {}
    for e in events:
        if isinstance(e, dict):
            by_board.setdefault(e.get("board_key"), []).append(e)
    rollout_fp = _sha({"registry_plan": plan["plan_fingerprint"], "wave": wave["wave_id"],
                       "shards": [(b["shard_id"], b["board_key"]) for b in schedule], "policy": policy})
    input_fp = _sha({"rollout": rollout_fp, "events": events, "arrivals": arrivals, "clock": clock})
    outcomes, start = [], 0
    if checkpoint is not None:
        if checkpoint.get("contract_version") != CONTRACT_VERSION or checkpoint.get("input_fingerprint") != input_fp:
            raise SimulationError("checkpoint does not match these inputs")
        outcomes, start = list(checkpoint["outcomes"]), checkpoint["next_index"]
    end = len(schedule) if max_boards is None else min(len(schedule), start + max_boards)
    for b in schedule[start:end]:
        outcomes.append(replay_board(b, by_board.get(b["board_key"], []), arrivals, policy, now))
    complete = end >= len(schedule)
    approval_state = check_approval(approval, rollout_fp, now)
    result = {"status": STATUS, "contract_version": CONTRACT_VERSION, "clock": clock, "complete": complete,
              "versions": {"simulation": CONTRACT_VERSION, "registry_plan": REGISTRY_PLAN_CONTRACT,
                           "shard_plan": SHARD_PLAN_CONTRACT, "policy": POLICY_CONTRACT, "approval": APPROVAL_CONTRACT},
              "registry_plan_fingerprint": plan["plan_fingerprint"], "rollout_fingerprint": rollout_fp,
              "wave": {"wave_id": wave["wave_id"], "number": wave_no, "cap": wave["cap"], "count": len(wave["keys"])},
              "approval": approval_state, "registry_plan_applyable": plan.get("applyable") is True,
              "boards": outcomes, "shards": [], "wave_gate": None, "wave_gate_if_approved": None, "alerts": [],
              "rollback_review": None, "summary": None,
              "checkpoint": {"status": STATUS, "contract_version": CONTRACT_VERSION, "input_fingerprint": input_fp,
                             "next_index": end, "total": len(schedule), "outcomes": outcomes}}
    if not complete:
        return result
    shards = []
    for sid in sorted({b["shard_id"] for b in outcomes if b["shard_id"]}):
        sb = [b for b in outcomes if b["shard_id"] == sid and b["outcome"] != "skipped"]
        gate, reasons = shard_gate(sb, policy) if sb else ("continue", ["no_boards_in_wave"])
        shards.append({"shard_id": sid, "boards": len(sb),
                       "counts": {o: sum(b["outcome"] == o for b in sb) for o in OUTCOMES},
                       "gate_if_approved": gate, "gate": "blocked" if approval_state["state"] == "blocked" else gate,
                       "reasons": reasons})
    in_wave = [b for b in outcomes if b["outcome"] != "skipped"]
    failed = sum(b["outcome"] == "failed" for b in in_wave)
    if in_wave and failed and failed / len(in_wave) >= policy["rollback_max_failed_ratio"] \
            or any(s["gate_if_approved"] == "rollback_review" for s in shards):
        wave_gate = "rollback_review"
    elif any(s["gate_if_approved"] == "pause" for s in shards) or any(b["outcome"] == "blocked" for b in in_wave):
        wave_gate = "pause"
    else:
        wave_gate = "continue"
    owner_actions = []
    if approval_state["state"] == "blocked":
        owner_actions.append("approve live canary for this exact rollout_fingerprint (ingest-rollout-approval-v1)")
    if not result["registry_plan_applyable"]:
        owner_actions.append("approve the #945 registry dry-run plan (registry-dry-run-approval-v1)")
    owner_actions += ["run the live canary outside this simulator", "review alerts and rollback review before any workflow change"]
    blocked = approval_state["state"] == "blocked" or not result["registry_plan_applyable"]
    alerts = build_alerts(outcomes, policy)
    result.update(
        shards=shards, wave_gate="blocked" if blocked else wave_gate, wave_gate_if_approved=wave_gate, alerts=alerts,
        rollback_review=rollback_review(plan, wave_cands, outcomes, wave_gate),
        summary={"counts": {o: sum(b["outcome"] == o for b in outcomes) for o in OUTCOMES},
                 "cleanup_eligible_boards": sum(b["cleanup_authorized"] for b in outcomes),
                 "fetch_metrics": {"boards_with_events": sum(b["fetch"] is not None for b in outcomes),
                                   "boards_complete": sum(b["complete_board"] for b in outcomes),
                                   "rows_seen": sum((b["fetch"] or {}).get("rows_seen") or 0 for b in outcomes),
                                   "rows_valid": sum((b["fetch"] or {}).get("rows_valid") or 0 for b in outcomes)},
                 "arrival_metrics": {"boards_with_arrivals": sum(b["arrival"] is not None for b in outcomes),
                                     "new_jobs": sum((b["arrival"] or {}).get("new_jobs") or 0 for b in outcomes),
                                     "reposts": sum((b["arrival"] or {}).get("reposts") or 0 for b in outcomes),
                                     "duplicates": sum((b["arrival"] or {}).get("duplicates") or 0 for b in outcomes)},
                 "threshold_breaches": sorted({a["kind"] for a in alerts}),
                 "skipped_gates": [] if not blocked else ["wave_gate", "shard_gates"],
                 "owner_actions_required": owner_actions, "alerts_sent": False, "cleanup_performed": False,
                 "live_readiness_claim": False})
    return result


def write_outputs(result: dict, out_dir: Path) -> list[Path]:
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise SimulationError(f"refusing to write into {bad}")
    target.mkdir(parents=True, exist_ok=True)
    sim = {k: v for k, v in result.items() if k not in ("checkpoint", "alerts", "rollback_review")}
    docs = {"simulation": sim, "checkpoint": result["checkpoint"],
            "alerts": {"status": STATUS, "contract_version": CONTRACT_VERSION, "sent": False, "alerts": result["alerts"]},
            "rollback": result["rollback_review"]}
    paths = []
    for key, obj in docs.items():
        if obj is None:
            continue
        p = target / OUTPUT_FILES[key]
        p.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        paths.append(p)
    return paths


def _load(p: Path | None) -> Any:
    return json.loads(p.read_text(encoding="utf-8")) if p else None


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--registry-plan", required=True, type=Path)
    a.add_argument("--shard-plan", required=True, type=Path)
    a.add_argument("--fetch-events", required=True, type=Path)
    a.add_argument("--arrivals", type=Path)
    a.add_argument("--policy", required=True, type=Path)
    a.add_argument("--approval", type=Path)
    a.add_argument("--clock", required=True)
    a.add_argument("--wave-id")
    a.add_argument("--checkpoint", type=Path)
    a.add_argument("--max-boards", type=int)
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        r = simulate(_load(args.registry_plan), _load(args.shard_plan), _load(args.fetch_events), _load(args.policy),
                     args.clock, _load(args.arrivals), _load(args.approval), args.wave_id, _load(args.checkpoint), args.max_boards)
        write_outputs(r, args.out_dir)
    except (SimulationError, OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({"status": r["status"], "complete": r["complete"], "wave_gate": r["wave_gate"],
                      "wave_gate_if_approved": r["wave_gate_if_approved"], "counts": (r["summary"] or {}).get("counts")}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
