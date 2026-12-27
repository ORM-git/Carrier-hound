"""Offline source-health alert routing dry run over #946 rollout-simulator alert records.

Deduplicates alert records by a stable fingerprint, applies a caller-supplied routing policy (severity mapping,
cooldowns, escalation rules, grouping, target labels), compares against a versioned previous alert state and a
source-health snapshot, and writes DRY_RUN_ONLY routing records, notification payload drafts, runbook entries and
the next alert state. It sends nothing and holds no address, URL, token or secret: targets are labels only
(e.g. ops_channel). It never creates cleanup, expiry, archive or source-disable actions. A payload draft is not a
sent or approved alert. #946 is read as files; its contract version is checked by value.

  python -m scripts.scraper.alert_routing_dry_run --simulation DRY_RUN_ONLY.rollout_simulation.json \
      --alerts DRY_RUN_ONLY.rollout_alerts.json --source-health health.json --policy policy.json \
      [--previous-state DRY_RUN_ONLY.alert_state.json] --clock 2026-12-02T12:00:00Z --out-dir out/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

CONTRACT_VERSION = "alert-routing-dry-run-v1"
POLICY_CONTRACT = "alert-routing-policy-v1"
STATE_CONTRACT = "alert-routing-state-v1"
HEALTH_CONTRACT = "alert-routing-source-health-v1"
SIMULATION_CONTRACT = "ingest-rollout-simulation-v1"  # #946
STATUS = "DRY_RUN_ONLY"
CLASSES = ("new", "ongoing", "resolved", "suppressed_cooldown", "suppressed_duplicate", "blocked", "conflicting")
IDENTITY_FIELDS = ("board_key", "provider", "token", "shard_id", "source_row")
FINGERPRINT_CHOICES = {"board_key", "provider", "token", "shard_id", "source_row", "kind", "reason"}
GROUP_DIMS = {"wave_id", "shard_id", "provider", "kind"}
FETCH_PROBLEM_KINDS = {"source_down", "board_not_found", "rate_limited", "incomplete_board", "conflicting_evidence"}
_LABEL = re.compile(r"^[a-z][a-z0-9_]{1,40}$")
_SECRETISH = re.compile(r"(@|://|token|secret|key|password|bearer|hooks?\b|webhook)", re.I)
_NUMBER = re.compile(r"[-+]?\d+(?:\.\d+)?")
OUTPUT_FILES = {"routing": "DRY_RUN_ONLY.alert_routing.json", "payloads": "DRY_RUN_ONLY.alert_payload_drafts.json",
                "runbook": "DRY_RUN_ONLY.alert_runbook.json", "state": "DRY_RUN_ONLY.alert_state.json"}
REPO = Path(__file__).resolve().parent.parent.parent
FORBIDDEN_OUT = (REPO / "data", REPO / ".github")


class RoutingError(ValueError):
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


def _iso(d: datetime) -> str:
    return d.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# ---- input checks ----------------------------------------------------------------------------------------

def check_policy(p: Any) -> dict:
    if not isinstance(p, dict) or p.get("contract_version") != POLICY_CONTRACT or p.get("status") != STATUS:
        raise RoutingError(f"policy must be {POLICY_CONTRACT} with status {STATUS}")
    need = {"severity_map", "severity_order", "targets", "cooldown_minutes", "escalation", "grouping",
            "fingerprint_fields", "missing_state", "notify_on_ongoing", "notify_on_resolve"}
    missing = sorted(need - set(p))
    if missing:
        raise RoutingError(f"policy is missing {missing}")
    order = p["severity_order"]
    if not isinstance(order, list) or not order or len(set(order)) != len(order):
        raise RoutingError("severity_order must be a non-empty list of distinct severities, lowest first")
    if not isinstance(p["severity_map"], dict) or not set(p["severity_map"].values()) <= set(order):
        raise RoutingError("severity_map values must be in severity_order")
    for sev in order:
        if sev not in p["targets"] or type(p["cooldown_minutes"].get(sev)) is not int or p["cooldown_minutes"][sev] < 0:
            raise RoutingError(f"severity {sev} needs a target label and a non-negative integer cooldown")
    labels = list(p["targets"].values()) + [r.get("target") for r in (p["escalation"].get("rules") or [])]
    for label in labels:
        if not isinstance(label, str) or not _LABEL.match(label) or _SECRETISH.search(label):
            raise RoutingError(f"target {label!r} must be a plain label like ops_channel, never an address, URL or secret")
    esc = p["escalation"]
    if not isinstance(esc, dict) or type(esc.get("enabled")) is not bool:
        raise RoutingError("escalation must state enabled: true|false explicitly")
    for r in esc.get("rules") or []:
        if r.get("from") not in order or r.get("to") not in order or type(r.get("after_notifications")) is not int:
            raise RoutingError("escalation rule needs from, to (in severity_order), after_notifications and target")
    g = p["grouping"]
    if type(g.get("enabled")) is not bool or not set(g.get("by") or []) <= GROUP_DIMS:
        raise RoutingError(f"grouping needs enabled and by ⊆ {sorted(GROUP_DIMS)}")
    if not p["fingerprint_fields"] or not set(p["fingerprint_fields"]) <= FINGERPRINT_CHOICES:
        raise RoutingError(f"fingerprint_fields must be a non-empty subset of {sorted(FINGERPRINT_CHOICES)}")
    if p["missing_state"] not in ("all_new", "block"):
        raise RoutingError("missing_state must be all_new or block")
    for f in ("notify_on_ongoing", "notify_on_resolve"):
        if type(p[f]) is not bool:
            raise RoutingError(f"{f} must be true or false")
    return p


def check_state(state: Any, policy: dict) -> tuple[dict | None, str]:
    """(alerts map, how). Missing state follows policy; malformed state blocks the run (raises)."""
    if state is None:
        if policy["missing_state"] == "block":
            raise RoutingError("previous alert state missing and policy.missing_state is block")
        return {}, "missing_treated_as_all_new"
    if not isinstance(state, dict) or state.get("contract_version") != STATE_CONTRACT or state.get("status") != STATUS \
            or not isinstance(state.get("alerts"), dict):
        raise RoutingError(f"previous alert state is malformed: need {STATE_CONTRACT}, status {STATUS}, alerts map")
    for fp, a in state["alerts"].items():
        if not isinstance(a, dict) or a.get("state") not in ("open", "resolved") or _when(a.get("first_seen")) is None \
                or _when(a.get("last_seen")) is None or type(a.get("notify_count")) is not int \
                or (a.get("last_notified_at") is not None and _when(a["last_notified_at"]) is None):
            raise RoutingError(f"previous alert state entry {fp[:12]} is malformed")
    return state["alerts"], "loaded"


def check_inputs(sim: Any, alerts: Any, health: Any, clock: str) -> datetime:
    for name, obj in (("simulation", sim), ("alerts", alerts)):
        if not isinstance(obj, dict) or obj.get("status") != STATUS or obj.get("contract_version") != SIMULATION_CONTRACT:
            raise RoutingError(f"{name} must be a {SIMULATION_CONTRACT} {STATUS} file")
    if alerts.get("sent") is not False or not isinstance(alerts.get("alerts"), list):
        raise RoutingError("alerts file must have sent: false and an alerts list")
    if not isinstance(health, dict) or health.get("contract_version") != HEALTH_CONTRACT or health.get("status") != STATUS \
            or not isinstance(health.get("boards"), dict) or _when(health.get("reference_time")) is None:
        raise RoutingError(f"source health must be {HEALTH_CONTRACT} with status {STATUS}, reference_time and boards")
    now = _when(clock)
    if now is None:
        raise RoutingError("clock must be an ISO timestamp supplied by the caller")
    return now


# ---- fingerprint and classification ---------------------------------------------------------------------

def reason_key(reason: Any) -> str:
    """Numbers stripped so 'freshness_lag 108.0 > 48' and 'freshness_lag 112.0 > 48' are one condition."""
    return _NUMBER.sub("#", str(reason or ""))


def fingerprint(alert: dict, severity: str, fields: list[str]) -> str:
    ident = alert.get("source_identity") or {}
    parts = {f: (alert.get("kind") if f == "kind" else reason_key(alert.get("reason")) if f == "reason" else ident.get(f))
             for f in sorted(fields)}
    return _sha({"contract_version": CONTRACT_VERSION, "severity": severity, **parts})


def _record(alert: dict, policy: dict, wave_id: str | None) -> dict:
    ident = alert.get("source_identity") or {}
    in_sev = alert.get("severity")
    sev = policy["severity_map"].get(in_sev)
    rec = {"fingerprint": None, "class": None, "reason": None, "kind": alert.get("kind"), "input_severity": in_sev,
           "severity": sev, "escalated": False, "target_label": None, "wave_id": wave_id,
           "source_identity": {f: ident.get(f) for f in IDENTITY_FIELDS} if ident else None,
           "board_key": ident.get("board_key"), "shard_id": ident.get("shard_id"), "provider": ident.get("provider"),
           "first_seen": None, "last_seen": None, "evidence": [alert], "cleanup_action": None}
    problems = []
    if alert.get("sent") is not False:
        problems.append("input_alert_not_marked_unsent")
    if not alert.get("kind") or sev is None:
        problems.append("unmapped_severity_or_missing_kind")
    if problems:
        rec.update({"class": "blocked", "reason": ",".join(problems)})
        return rec
    rec["fingerprint"] = fingerprint(alert, sev, policy["fingerprint_fields"])
    return rec


def route(sim: dict, alerts_file: dict, health: dict, policy: Any, clock: str, previous_state: Any = None) -> dict:
    policy = check_policy(policy)
    now = check_inputs(sim, alerts_file, health, clock)
    prev, state_how = check_state(previous_state, policy)
    wave_id = (sim.get("wave") or {}).get("wave_id")
    health_ref = _when(health["reference_time"])
    recs = [_record(a, policy, wave_id) for a in alerts_file["alerts"]]
    recs.sort(key=lambda r: (r["fingerprint"] or "~", r["evidence"][0].get("alert_id") or ""))

    # in-run duplicates: first record per fingerprint is primary; the rest keep their evidence and point at it
    primary: dict[str, dict] = {}
    for r in recs:
        if r["class"]:
            continue
        fp = r["fingerprint"]
        if fp in primary:
            r.update({"class": "suppressed_duplicate", "reason": f"same fingerprint as {primary[fp]['evidence'][0].get('alert_id')}"})
            primary[fp]["evidence"].append(r["evidence"][0])
        else:
            primary[fp] = r

    for fp, r in primary.items():
        p = prev.get(fp) if prev else None
        h = health["boards"].get(r["board_key"]) if r["board_key"] else None
        r["first_seen"] = p["first_seen"] if p and p["state"] == "open" else _iso(now)
        r["last_seen"] = _iso(now)
        if r["kind"] in FETCH_PROBLEM_KINDS and h and h.get("state") == "completed" and health_ref >= now:
            r.update({"class": "conflicting", "reason": "source_health_reports_completed_at_or_after_clock"})
            continue
        if not p or p["state"] != "open":
            r.update({"class": "new", "reason": "no_open_alert_with_this_fingerprint", "target_label": policy["targets"][r["severity"]]})
            continue
        since = (now - _when(p["last_notified_at"])).total_seconds() / 60 if p.get("last_notified_at") else None
        cooldown = policy["cooldown_minutes"][r["severity"]]
        if since is not None and since < cooldown:
            r.update({"class": "suppressed_cooldown", "reason": f"last notified {round(since, 1)} min ago < cooldown {cooldown} min"})
            continue
        rule = None
        if policy["escalation"]["enabled"]:
            rule = next((x for x in policy["escalation"]["rules"] if x["from"] == r["severity"]
                         and p["notify_count"] >= x["after_notifications"]), None)
        if rule:
            r.update({"class": "ongoing", "escalated": True, "severity": rule["to"], "target_label": rule["target"],
                      "reason": f"open since {p['first_seen']}; {p['notify_count']} notifications >= {rule['after_notifications']}: escalate {rule['from']} -> {rule['to']}"})
        else:
            r.update({"class": "ongoing", "reason": "open after cooldown" + ("" if policy["notify_on_ongoing"] else "; policy: no reminder"),
                      "target_label": policy["targets"][r["severity"]] if policy["notify_on_ongoing"] else None})

    current = set(primary)
    resolved = []
    for fp, p in sorted((prev or {}).items()):
        if p["state"] != "open" or fp in current:
            continue
        bk = p.get("board_key")
        h = health["boards"].get(bk) if bk else None
        ok = (h is not None and h.get("state") == "completed") or (bk is None and p.get("kind", "").startswith("coverage_gap"))
        resolved.append({"fingerprint": fp, "class": "resolved" if ok else "blocked",
                         "reason": "absent_from_current_alerts_and_source_health_completed" if ok
                         else "absent_from_current_alerts_but_resolution_unconfirmed",
                         "kind": p.get("kind"), "input_severity": None, "severity": p.get("severity"), "escalated": False,
                         "target_label": policy["targets"].get(p.get("severity")) if ok and policy["notify_on_resolve"] else None,
                         "wave_id": wave_id, "source_identity": p.get("source_identity"), "board_key": bk,
                         "shard_id": (p.get("source_identity") or {}).get("shard_id"), "provider": (p.get("source_identity") or {}).get("provider"),
                         "first_seen": p["first_seen"], "last_seen": p["last_seen"], "evidence": [{"previous_state": p, "source_health": h}],
                         "cleanup_action": None})
    records = recs + resolved
    groups, payloads = build_payloads(records, policy, wave_id, sim)
    runbook = [runbook_entry(r, sim) for r in records if r["class"] == "new" or r["escalated"]]
    next_state = build_state(prev or {}, records, now)
    counts = {c: sum(r["class"] == c for r in records) for c in CLASSES}
    return {
        "routing": {"status": STATUS, "contract_version": CONTRACT_VERSION, "clock": clock,
                    "versions": {"routing": CONTRACT_VERSION, "policy": POLICY_CONTRACT, "state": STATE_CONTRACT,
                                 "source_health": HEALTH_CONTRACT, "simulation": SIMULATION_CONTRACT},
                    "previous_state": state_how, "wave_id": wave_id, "rollout_fingerprint": sim.get("rollout_fingerprint"),
                    "records": records, "groups": groups,
                    "summary": {"counts": counts, "suppressed": counts["suppressed_cooldown"] + counts["suppressed_duplicate"],
                                "groups": len(groups), "payload_drafts": len(payloads),
                                "escalations": sum(r["escalated"] for r in records), "runbook_entries": len(runbook),
                                "cleanup_actions": [], "alerts_sent": False, "approved": False, "live_claim": False}},
        "payloads": {"status": STATUS, "contract_version": CONTRACT_VERSION, "sent": False, "drafts": payloads},
        "runbook": {"status": STATUS, "contract_version": CONTRACT_VERSION, "entries": runbook},
        "state": next_state,
    }


# ---- payloads, runbook, state -------------------------------------------------------------------------------

_ACTION = {"source_down": "inspect the board's fetch evidence and provider status; keep the board out of cleanup",
           "board_not_found": "confirm the board token with the employer before any registry change",
           "rate_limited": "check politeness/cooldown settings; do not raise request rates",
           "incomplete_board": "inspect pagination and schema mapping; treat the board as partial",
           "conflicting_evidence": "reconcile the source identity before trusting any outcome",
           "stale": "check why no complete fetch arrived within the stale window",
           "duplicate_repost_rate": "review dedupe and repost evidence for this board",
           "freshness_lag": "check newest posted_at against the board itself",
           "coverage_gap_country": "review coverage for the country before any rollout claim",
           "coverage_gap_occupation": "review coverage for the occupation before any rollout claim"}


def _notifiable(r: dict) -> bool:
    return r["target_label"] is not None and r["class"] in ("new", "ongoing", "resolved")


def build_payloads(records: list[dict], policy: dict, wave_id: str | None, sim: dict) -> tuple[list[dict], list[dict]]:
    order = policy["severity_order"]
    note = [r for r in records if _notifiable(r)]
    dims = policy["grouping"]["by"] if policy["grouping"]["enabled"] else []
    buckets: dict[tuple, list[dict]] = {}
    for r in note:
        key = (r["class"], r["target_label"]) + tuple(str(r.get(d) if d != "kind" else r["kind"]) for d in dims)
        if not dims:
            key += (r["fingerprint"],)
        buckets.setdefault(key, []).append(r)
    groups, drafts = [], []
    for key, members in sorted(buckets.items()):
        members.sort(key=lambda r: r["fingerprint"])
        sev = max((m["severity"] for m in members), key=order.index)
        gid = "ag-" + _sha([m["fingerprint"] for m in members] + [key[0]])[:12]
        groups.append({"group_id": gid, "by": dims, "key": list(key[2:2 + len(dims)]), "class": key[0],
                       "fingerprints": [m["fingerprint"] for m in members],
                       "members": [{"fingerprint": m["fingerprint"], "board_key": m["board_key"], "kind": m["kind"],
                                    "evidence": m["evidence"]} for m in members]})
        kinds = sorted({m["kind"] for m in members})
        boards = sorted({m["board_key"] for m in members if m["board_key"]})
        verb = {"new": "New", "ongoing": "Ongoing", "resolved": "Resolved"}[key[0]]
        drafts.append({
            "draft_id": "pd-" + _sha([gid, key[1], sev])[:12], "contract_version": CONTRACT_VERSION, "status": STATUS,
            "type": "resolution" if key[0] == "resolved" else ("escalation" if any(m["escalated"] for m in members) else key[0]),
            "target_label": key[1], "severity": sev, "group_id": gid,
            "summary": f"{verb} {sev}: {', '.join(kinds)} on {len(boards) or 'no'} board(s) in wave {wave_id}",
            "source_identity": [m["source_identity"] for m in members],
            "board_keys": boards, "shard_ids": sorted({m["shard_id"] for m in members if m["shard_id"]}), "wave_id": wave_id,
            "first_seen": min(m["first_seen"] for m in members), "last_seen": max(m["last_seen"] for m in members),
            "evidence_hashes": sorted({e.get("evidence_hash") for m in members for e in m["evidence"] if e.get("evidence_hash")}),
            "recommended_owner_action": "; ".join(_ACTION.get(k, "review the evidence") for k in kinds) if key[0] != "resolved"
            else "confirm recovery from the source-health evidence; no action is taken automatically",
            "cleanup_action": None, "sent": False, "approved": False})
    return groups, drafts


def runbook_entry(r: dict, sim: dict) -> dict:
    return {"runbook_id": "rb-" + _sha([r["fingerprint"], r["class"], r["escalated"]])[:12], "fingerprint": r["fingerprint"],
            "class": r["class"], "escalated": r["escalated"], "severity": r["severity"], "kind": r["kind"],
            "board_key": r["board_key"], "shard_id": r["shard_id"], "wave_id": r["wave_id"],
            "what_happened": f"{r['kind']} ({r['input_severity']} -> {r['severity']}): {r['evidence'][0].get('reason')}",
            "evidence_to_inspect": {"alert_ids": [e.get("alert_id") for e in r["evidence"]],
                                    "evidence_hashes": sorted({e.get("evidence_hash") for e in r["evidence"] if e.get("evidence_hash")}),
                                    "event_evidence_hashes": sorted({e.get("event_evidence_hash") for e in r["evidence"] if e.get("event_evidence_hash")}),
                                    "rollout_fingerprint": sim.get("rollout_fingerprint"), "escalation_reason": r["reason"] if r["escalated"] else None},
            "do_not_automatically": ["expire, archive or clean up jobs for this source", "disable or remove the source",
                                     "write the registry or change a workflow", "send this alert", "retry faster or raise request rates"],
            "owner_gate": "owner reviews this entry; any registry rollback goes through the #945 rollback review and #943 gates",
            "rollback": "no automatic rollback; see the #946 rollout rollback review for rows added by the dry-run plan"}


def build_state(prev: dict, records: list[dict], now: datetime) -> dict:
    alerts = {fp: dict(a) for fp, a in prev.items()}
    for r in records:
        fp = r["fingerprint"]
        if not fp or r["class"] in ("suppressed_duplicate", "blocked"):
            continue
        a = alerts.get(fp, {"notify_count": 0, "last_notified_at": None})
        if r["class"] == "resolved":
            a.update(state="resolved", last_seen=_iso(now))
        elif r["class"] == "conflicting":
            if fp not in alerts:
                continue  # evidence disagrees: never open an alert nobody was told about
            a.update(last_seen=_iso(now))
        else:
            a.update(state="open", first_seen=r["first_seen"], last_seen=r["last_seen"], kind=r["kind"], severity=r["severity"],
                     board_key=r["board_key"], source_identity=r["source_identity"])
            if _notifiable(r):  # would-notify only: nothing is sent
                a.update(last_notified_at=_iso(now), notify_count=a["notify_count"] + 1)
        alerts[fp] = a
    return {"status": STATUS, "contract_version": STATE_CONTRACT, "generated_at": _iso(now),
            "note": "would-notify bookkeeping for the next dry run; nothing was sent", "alerts": dict(sorted(alerts.items()))}


def write_outputs(result: dict, out_dir: Path) -> list[Path]:
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise RoutingError(f"refusing to write into {bad}")
    target.mkdir(parents=True, exist_ok=True)
    paths = []
    for key, name in OUTPUT_FILES.items():
        p = target / name
        p.write_text(json.dumps(result[key], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        paths.append(p)
    return paths


def _load(p: Path | None) -> Any:
    return json.loads(p.read_text(encoding="utf-8")) if p else None


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--simulation", required=True, type=Path)
    a.add_argument("--alerts", required=True, type=Path)
    a.add_argument("--source-health", required=True, type=Path)
    a.add_argument("--policy", required=True, type=Path)
    a.add_argument("--previous-state", type=Path)
    a.add_argument("--clock", required=True)
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        r = route(_load(args.simulation), _load(args.alerts), _load(args.source_health), _load(args.policy), args.clock,
                  _load(args.previous_state))
        write_outputs(r, args.out_dir)
    except (RoutingError, OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    s = r["routing"]["summary"]
    print(json.dumps({"status": STATUS, "counts": s["counts"], "payload_drafts": s["payload_drafts"], "escalations": s["escalations"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
