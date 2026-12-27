"""Offline release evidence bundle for the scraper dry-run stack (#933/#937/#939/#943/#944/#945/#946/#947).

Reads an artifact manifest (path, type, producing PR/branch, contractVersion, sha256, status, caller-supplied
generatedAt), verifies every artifact's hash, status and contract, cross-checks board identity and counts across
artifacts, and writes one owner-reviewable packet: a bundle manifest, an owner summary and a blank approval
template. Top-level status is OWNER_REVIEW_REQUIRED or BLOCKED, never APPROVED or READY_FOR_LIVE. It approves,
activates, fetches, sends and writes nothing outside --out-dir. A complete bundle is not owner approval, live
readiness, production capacity or alert delivery.

  python -m scripts.scraper.release_evidence_bundle bundle --manifest artifacts.json --out-dir out/
  python -m scripts.scraper.release_evidence_bundle verify --manifest artifacts.json --bundle out/release_bundle_manifest.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import ats_detect as ad

CONTRACT_VERSION = "release-evidence-bundle-v1"
MANIFEST_CONTRACT = "release-artifact-manifest-v1"
APPROVAL_CONTRACT = "release-owner-approval-v1"
STATUS_ALLOWLIST = {"version": "release-status-allowlist-v1",
                    "allowed": ("DRY_RUN_ONLY", "TEST_ONLY", "PROPOSAL", "OFFLINE_EVIDENCE")}
OWNER_REVIEW, BLOCKED = "OWNER_REVIEW_REQUIRED", "BLOCKED"
OUTPUT_FILES = ("release_bundle_manifest.json", "release_owner_summary.json", "release_owner_summary.md",
                "release_approval_template.json")
REPO = Path(__file__).resolve().parent.parent.parent
FORBIDDEN_OUT = (REPO / "data", REPO / ".github")


def _intrinsic(cond: Callable[[dict], bool], what: str) -> tuple[Callable[[dict], bool], str]:
    return cond, what


# type -> expected contract, PR, and the artifact's own non-live markers (checked in addition to the declared status)
TYPES: dict[str, dict] = {
    "verified_board_proposals": {"contract": "verified-board-pipeline-v1", "pr": 933, "marker": _intrinsic(
        lambda a: a.get("kind") == "verified_board_proposal_wave", "kind == verified_board_proposal_wave")},
    "shard_plan": {"contract": "ingest-scale-plan-v1", "pr": 937, "marker": _intrinsic(
        lambda a: a.get("enabled") is False and a.get("alerts_sent") is False and a.get("requests_made") == 0,
        "enabled false, alerts_sent false, requests_made 0")},
    "coverage_matrix": {"contract": "ats-coverage-matrix-v1", "pr": 939, "marker": _intrinsic(
        lambda a: a.get("live_coverage_claim") is False, "live_coverage_claim false")},
    "policy_preflight": {"contract": "scraper-activation-preflight-v1", "pr": 943, "marker": _intrinsic(
        lambda a: a.get("requests_made") == 0 and a.get("legal_conclusion") is None, "requests_made 0, legal_conclusion null")},
    "career_discovery": {"contract": "career-page-discovery-v1", "pr": 944, "marker": _intrinsic(
        lambda a: a.get("requests_made") == 0 and a.get("verified") == 0, "requests_made 0, verified 0")},
    "registry_dry_run": {"contract": "registry-dry-run-v1", "pr": 945, "marker": _intrinsic(
        lambda a: a.get("status") == "DRY_RUN_ONLY", "status DRY_RUN_ONLY")},
    "rollout_simulation": {"contract": "ingest-rollout-simulation-v1", "pr": 946, "marker": _intrinsic(
        lambda a: a.get("status") == "DRY_RUN_ONLY" and (a.get("summary") or {}).get("alerts_sent") is False
        and (a.get("summary") or {}).get("cleanup_performed") is False, "status DRY_RUN_ONLY, no alerts sent, no cleanup")},
    # companion of rollout_simulation: #946 writes its alert records to a separate file
    "rollout_alerts": {"contract": "ingest-rollout-simulation-v1", "pr": 946, "marker": _intrinsic(
        lambda a: a.get("status") == "DRY_RUN_ONLY" and a.get("sent") is False, "status DRY_RUN_ONLY, sent false")},
    "alert_routing_dry_run": {"contract": "alert-routing-dry-run-v1", "pr": 947, "marker": _intrinsic(
        lambda a: a.get("status") == "DRY_RUN_ONLY" and (a.get("summary") or {}).get("alerts_sent") is False
        and (a.get("summary") or {}).get("approved") is False, "status DRY_RUN_ONLY, alerts_sent false, approved false")},
}
REQUIRED_TYPES = tuple(TYPES)


class BundleError(ValueError):
    pass


def _sha_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _sha(obj: Any) -> str:
    return _sha_bytes(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode())


# ---- artifact loading and integrity -----------------------------------------------------------------------

def load_artifacts(manifest: Any, base: Path) -> tuple[dict, list[dict], list[dict]]:
    """(artifacts by type, artifact rows for the bundle, integrity check results)."""
    checks: list[dict] = []

    def fail(name, detail, **ev):
        checks.append({"check": name, "result": "blocked", "detail": detail, "evidence": ev})

    if not isinstance(manifest, dict) or manifest.get("contract_version") != MANIFEST_CONTRACT:
        raise BundleError(f"artifact manifest must be {MANIFEST_CONTRACT}")
    try:
        datetime.fromisoformat(str(manifest.get("generated_at")).replace("Z", "+00:00"))
    except ValueError:
        raise BundleError("artifact manifest needs a caller-supplied ISO generated_at")
    entries = manifest.get("artifacts")
    if not isinstance(entries, list):
        raise BundleError("artifact manifest needs an artifacts list")
    by_type: dict[str, list[dict]] = {}
    for e in entries:
        if isinstance(e, dict):
            by_type.setdefault(e.get("type"), []).append(e)
    for t in sorted(set(by_type) - set(TYPES), key=str):
        fail("unknown_artifact_type", f"unknown artifact type {t!r}", type=t)
    loaded, rows = {}, []
    for t in REQUIRED_TYPES:
        es = by_type.get(t, [])
        if not es:
            fail("missing_artifact", f"missing artifact type {t}", type=t)
            continue
        if len(es) > 1:
            fail("duplicate_artifact", f"{len(es)} artifacts of type {t}", type=t)
            continue
        e = es[0]
        row = {"type": t, "path": e.get("path"), "producing_pr": e.get("producing_pr"), "branch": e.get("branch"),
               "contract_version": e.get("contract_version"), "status": e.get("status"), "sha256": e.get("sha256"),
               "verified": False}
        rows.append(row)
        path = base / str(e.get("path") or "")
        try:
            raw = path.read_bytes()
        except OSError as exc:
            fail("artifact_unreadable", f"{t}: {exc.__class__.__name__}", type=t, path=e.get("path"))
            continue
        if _sha_bytes(raw) != e.get("sha256"):
            fail("hash_mismatch", f"{t}: sha256 does not match the manifest", type=t, path=e.get("path"),
                 declared=e.get("sha256"), actual=_sha_bytes(raw))
            continue
        try:
            art = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            fail("artifact_unreadable", f"{t}: not UTF-8 JSON", type=t, path=e.get("path"))
            continue
        spec = TYPES[t]
        own = art.get("contract_version") if isinstance(art, dict) else None
        if not e.get("contract_version") or not own:
            fail("contract_version_missing", f"{t}: contract_version missing", type=t, declared=e.get("contract_version"), artifact=own)
            continue
        if not (e["contract_version"] == own == spec["contract"]):
            fail("contract_version_unknown", f"{t}: expected {spec['contract']}", type=t, declared=e["contract_version"], artifact=own)
            continue
        if e.get("status") not in STATUS_ALLOWLIST["allowed"]:
            fail("live_or_unknown_status", f"{t}: declared status {e.get('status')!r} is not in {STATUS_ALLOWLIST['version']}",
                 type=t, declared=e.get("status"))
            continue
        if "status" in art and (art["status"] not in STATUS_ALLOWLIST["allowed"] or art["status"] != e["status"]):
            fail("live_or_unknown_status", f"{t}: artifact status {art['status']!r} vs declared {e['status']!r}",
                 type=t, declared=e["status"], artifact=art["status"])
            continue
        cond, what = spec["marker"]
        if not cond(art):
            fail("non_live_marker_missing", f"{t}: expected {what}", type=t)
            continue
        row["verified"] = True
        loaded[t] = art
    if len(loaded) == len(REQUIRED_TYPES):
        checks.append({"check": "artifact_integrity", "result": "passed",
                       "detail": f"{len(loaded)} artifacts: hash, contract, allowed status and non-live markers verified", "evidence": {}})
    return loaded, rows, checks


# ---- cross-checks -----------------------------------------------------------------------------------------

def _url(u: Any) -> str | None:
    return ad.normalize_url(u)[0] if isinstance(u, str) and u.strip() else None


def board_views(a: dict) -> dict[str, list[dict]]:
    """board_key -> [{artifact, fields}] from every artifact that names the board."""
    views: dict[str, list[dict]] = {}

    def add(art, key, **f):
        if key:
            f = {k: v for k, v in f.items() if v is not None}
            if "provider" in f:
                f["provider"] = str(f["provider"]).lower()
            if "token" in f:
                f["token"] = str(f["token"]).casefold()
            views.setdefault(str(key).casefold(), []).append({"artifact": art, "fields": f})

    w = a["verified_board_proposals"]
    for r in w.get("records") or []:
        add("verified_board_proposals", r.get("board_id"), provider=r.get("provider"), token=r.get("token"),
            board_url=_url(r.get("board_url")), source_row=r.get("source_row"), evidence_hash=r.get("evidence_hash"), wave=w.get("wave"))
    for e in a["shard_plan"].get("entries") or []:
        pv = e.get("provenance") or {}
        add("shard_plan", e.get("board_key"), provider=e.get("provider"), token=e.get("token"), shard_id=e.get("shard_id"),
            source_row=pv.get("source_row"), evidence_hash=pv.get("evidence_hash"), wave=pv.get("wave"))
    plan = a["registry_dry_run"]
    wave_of = {k: wv.get("wave_id") for wv in plan.get("waves") or [] for k in wv.get("keys") or []}
    for c in plan.get("candidates") or []:
        if c.get("kind") == "verified_board_proposal" and c.get("key"):
            n = c.get("normalized") or {}
            add("registry_dry_run", c["key"], provider=n.get("provider"), token=n.get("token"), board_url=_url(n.get("board_url")),
                source_row=n.get("source_row"), evidence_hash=n.get("evidence_hash"), registry_action=c.get("action"),
                wave=c.get("wave"), wave_id=wave_of.get(c["key"]))
    sim = a["rollout_simulation"]
    for b in sim.get("boards") or []:
        add("rollout_simulation", b.get("board_key"), provider=b.get("provider"), token=b.get("token"), shard_id=b.get("shard_id"),
            source_row=b.get("source_row"), evidence_hash=b.get("evidence_hash"), registry_action=b.get("registry_action"),
            wave_id=(sim.get("wave") or {}).get("wave_id") if b.get("in_wave") else None)
    for al in a["rollout_alerts"].get("alerts") or []:
        si = al.get("source_identity") or {}
        add("rollout_alerts", si.get("board_key"), provider=si.get("provider"), token=si.get("token"), shard_id=si.get("shard_id"),
            source_row=si.get("source_row"), evidence_hash=al.get("evidence_hash"))
    rt = a["alert_routing_dry_run"]
    for r in rt.get("records") or []:
        si = r.get("source_identity") or {}
        add("alert_routing_dry_run", r.get("board_key"), provider=r.get("provider"), token=si.get("token"),
            shard_id=r.get("shard_id"), source_row=si.get("source_row"), wave_id=r.get("wave_id"))
    return views


def check_board_identity(a: dict) -> dict:
    conflicts = []
    for key, vs in sorted(board_views(a).items()):
        for i, x in enumerate(vs):
            for y in vs[i + 1:]:
                for f in sorted(set(x["fields"]) & set(y["fields"])):
                    if x["fields"][f] != y["fields"][f]:
                        conflicts.append({"board_key": key, "field": f,
                                          "a": {"artifact": x["artifact"], "value": x["fields"][f]},
                                          "b": {"artifact": y["artifact"], "value": y["fields"][f]}})
    uniq = []
    for c in conflicts:  # the same pair can be seen once per field; keep each (board, field, a, b) once
        if c not in uniq:
            uniq.append(c)
    return {"check": "board_identity", "result": "conflicting" if uniq else "passed",
            "detail": f"{len(uniq)} field mismatches" if uniq else "provider, token, board URL, source row, evidence hash, "
            "registry action, shard id and wave agree wherever a board appears", "evidence": {"conflicts": uniq}}


def _cmp(name: str, left: tuple[str, Any], right: tuple[str, Any], detail: str) -> dict:
    ok = left[1] == right[1]
    return {"check": name, "result": "passed" if ok else "conflicting", "detail": detail,
            "evidence": {"a": {"source": left[0], "value": left[1]}, "b": {"source": right[0], "value": right[1]}}}


def check_counts(a: dict) -> list[dict]:
    w, plan, sim, alerts, rt = (a["verified_board_proposals"], a["registry_dry_run"], a["rollout_simulation"],
                                a["rollout_alerts"], a["alert_routing_dry_run"])
    verified = sorted(r["board_id"].casefold() for r in w.get("records") or [] if r.get("status") == "verified" and r.get("board_id"))
    reg_props = sorted(c["key"] for c in plan.get("candidates") or [] if c.get("kind") == "verified_board_proposal" and c.get("key"))
    wave = next((wv for wv in plan.get("waves") or [] if wv.get("wave_id") == (sim.get("wave") or {}).get("wave_id")), {})
    adds = {c["key"] for c in plan.get("candidates") or [] if c.get("action") == "add"}
    reg_adds = sorted(k for k in wave.get("keys") or [] if k in adds)
    sim_adds = sorted(b["board_key"] for b in sim.get("boards") or [] if b.get("registry_action") == "add" and b.get("in_wave"))
    alert_ids = sorted(x.get("alert_id") for x in alerts.get("alerts") or [])
    routed_ids = sorted(e.get("alert_id") for r in rt.get("records") or [] for e in r.get("evidence") or [] if e.get("alert_id"))
    counts = (rt.get("summary") or {}).get("counts") or {}
    disc = a["career_discovery"]
    shard_ids = {e.get("board_key"): e.get("shard_id") for e in a["shard_plan"].get("entries") or []}
    sim_shards = {b["board_key"]: b.get("shard_id") for b in sim.get("boards") or [] if b.get("shard_id")}
    return [
        _cmp("proposals_vs_registry", ("verified_board_proposals.verified_records", verified),
             ("registry_dry_run.verified_board_proposal_candidates", reg_props), "every verified proposal is a registry candidate, no extras"),
        _cmp("registry_adds_vs_rollout", ("registry_dry_run.wave_adds", reg_adds), ("rollout_simulation.in_wave_adds", sim_adds),
             "registry adds of the simulated wave equal the rollout's add boards"),
        _cmp("rollout_shards_vs_shard_plan", ("shard_plan.entries", {k: shard_ids.get(k) for k in sim_shards}),
             ("rollout_simulation.boards", sim_shards), "every simulated board sits in the shard the shard plan assigned"),
        _cmp("rollout_alerts_vs_routing", ("rollout_alerts.alert_ids", alert_ids), ("alert_routing_dry_run.evidence_alert_ids", routed_ids),
             "every simulated alert is routed exactly once (duplicates keep their evidence on the primary record)"),
        _cmp("routing_suppressed_and_groups", ("alert_routing_dry_run.summary", [(rt.get("summary") or {}).get("suppressed"),
                                                                                   (rt.get("summary") or {}).get("groups")]),
             ("alert_routing_dry_run.records/groups", [counts.get("suppressed_cooldown", 0) + counts.get("suppressed_duplicate", 0),
                                                       len(rt.get("groups") or [])]), "suppressed and group counts match the records"),
        _cmp("wave_and_fingerprint_chain", ("registry_dry_run", [plan.get("plan_fingerprint"), wave.get("wave_id"), sim.get("rollout_fingerprint")]),
             ("rollout_simulation/alert_routing", [sim.get("registry_plan_fingerprint"), rt.get("wave_id"), rt.get("rollout_fingerprint")]),
             "plan fingerprint, wave id and rollout fingerprint carry through #945 -> #946 -> #947"),
        _cmp("discovery_vs_registry", ("career_discovery.records", len(disc.get("records") or [])),
             ("registry_dry_run.career_page_discovery_candidates", sum(c.get("kind") == "career_page_discovery" for c in plan.get("candidates") or [])),
             "every discovery record is in the registry plan (as discovery-only)"),
        _cmp("coverage_vs_registry", ("coverage_matrix.row02.counts", (a["coverage_matrix"].get("row02") or {}).get("counts")),
             ("registry_dry_run.summary.coverage_context", (plan.get("summary") or {}).get("coverage_context")),
             "the registry plan echoes this coverage matrix"),
    ]


def check_policy(a: dict) -> dict:
    s = a["policy_preflight"].get("summary") or {}
    active = {k: v.get("counts", {}).get("active_code_path", 0) for k, v in s.items()}
    bad = {k: n for k, n in active.items() if n}
    return {"check": "source_policy_preflight", "result": "blocked" if bad else "passed",
            "detail": f"active_code_path hits need review: {bad}" if bad else "no active_code_path hit for any audited source",
            "evidence": {"active_code_path": active}}


def owner_gates(a: dict) -> list[dict]:
    plan, sim, rt, m = a["registry_dry_run"], a["rollout_simulation"], a["alert_routing_dry_run"], a["coverage_matrix"]
    note = "approval fixtures are contract tests only; nothing here is an approval"
    return [
        {"gate": "merge_stack", "why": "producing PRs are listed in the artifact manifest; merging them is an owner action (GitHub is not queried)", "evidence": "artifact manifest producing_pr"},
        {"gate": "registry_write", "why": f"#945 applyable={plan.get('applyable')}, approval={ (plan.get('approval') or {}).get('state')}", "evidence": "registry_dry_run.approval", "note": note},
        {"gate": "live_verification_wave", "why": "proposal evidence is fixture/cached only", "evidence": "verified_board_proposals.records[].evidence_kind"},
        {"gate": "live_canary_rollout", "why": f"#946 wave_gate={sim.get('wave_gate')} (if approved: {sim.get('wave_gate_if_approved')})", "evidence": "rollout_simulation.approval", "note": note},
        {"gate": "alert_delivery", "why": f"#947 alerts_sent={(rt.get('summary') or {}).get('alerts_sent')}; drafts use target labels only", "evidence": "alert_routing_dry_run.summary"},
        {"gate": "adapter_build", "why": f"#939 has {len((m.get('row76') or {}).get('adapter_candidates') or [])} adapter candidates; none built", "evidence": "coverage_matrix.row76"},
        {"gate": "country_rollout", "why": f"#939 row13 dropdown_action={(m.get('row13') or {}).get('dropdown_action')}", "evidence": "coverage_matrix.row13"},
    ]


# ---- bundle ---------------------------------------------------------------------------------------------------

def build(manifest: Any, base: Path) -> dict:
    loaded, rows, integrity = load_artifacts(manifest, base)
    cross = []
    if len(loaded) == len(REQUIRED_TYPES):
        cross = [check_board_identity(loaded), *check_counts(loaded), check_policy(loaded)]
    blocked = [c for c in integrity + cross if c["result"] in ("blocked", "conflicting")]
    status = BLOCKED if blocked or len(loaded) < len(REQUIRED_TYPES) else OWNER_REVIEW
    gates = owner_gates(loaded) if len(loaded) == len(REQUIRED_TYPES) else []
    bundle = {
        "status": status, "contract_version": CONTRACT_VERSION, "generated_at": manifest["generated_at"],
        "status_allowlist": STATUS_ALLOWLIST["version"], "artifact_manifest_sha256": _sha(manifest),
        "artifacts": rows, "integrity_checks": integrity, "cross_checks": cross,
        "blocked_gates": [{"check": c["check"], "result": c["result"], "detail": c["detail"]} for c in blocked],
        "owner_gates": [{"gate": g["gate"], "status": "owner_approval_required"} for g in gates],
        "pr_refs": sorted({r["producing_pr"] for r in rows if r.get("producing_pr") is not None}, key=str),
        "claims": {"approved": False, "activated": False, "live_evidence": False, "alerts_delivered": False},
    }
    bundle["bundle_sha256"] = _sha(bundle)
    return {"bundle": bundle, "summary": owner_summary(bundle, loaded, gates), "approval_template": approval_template(bundle, gates)}


def owner_summary(bundle: dict, a: dict, gates: list[dict]) -> dict:
    fixture_only = []
    if "verified_board_proposals" in a:
        kinds = sorted({r.get("evidence_kind") for r in a["verified_board_proposals"].get("records") or []})
        fixture_only.append({"artifact": "verified_board_proposals", "why": f"board evidence kinds {kinds}; no live verification"})
    for t, why in (("career_discovery", "supplied HTML snapshots only; nothing fetched"),
                   ("rollout_simulation", "supplied fetch-event fixtures; no ingestion ran"),
                   ("alert_routing_dry_run", "routing of simulated alerts; nothing sent"),
                   ("coverage_matrix", "supplied company export; not live coverage")):
        if t in a:
            fixture_only.append({"artifact": t, "why": why})
    return {
        "status": bundle["status"], "contract_version": CONTRACT_VERSION, "generated_at": bundle["generated_at"],
        "bundle_sha256": bundle["bundle_sha256"],
        "code_complete_offline": [{"artifact": r["type"], "producing_pr": r["producing_pr"], "contract_version": r["contract_version"],
                                   "verified": r["verified"]} for r in bundle["artifacts"]],
        "fixture_only_evidence": fixture_only,
        "owner_approvals_required": gates,
        "live_checks_required": ["live verification wave (<= 200 boards) with cached evidence collected by the owner",
                                 "live canary of the approved wave, then re-run #946 on real fetch events",
                                 "alert delivery test to a real target, after the owner picks one",
                                 "production check for hidden legacy-source rows left by the #943 review (O1)"],
        "rollback_notes": ["#945 DRY_RUN_ONLY.rollback.json removes only rows the plan added (enabled:false)",
                           "#946 rollback review lists the wave's added rows; it generates no command",
                           "no cleanup, expiry, archive or source disabling is authorized by any artifact"],
        "blocked_gates": bundle["blocked_gates"],
        "not_claimed": ["owner approval", "live readiness", "production capacity", "alert delivery"],
    }


def approval_template(bundle: dict, gates: list[dict]) -> dict:
    return {"contract_version": APPROVAL_CONTRACT, "bundle_sha256": bundle["bundle_sha256"], "bundle_status": bundle["status"],
            "gates": [{"gate": g["gate"], "decision": "", "notes": ""} for g in gates],
            "approved_by": "", "approved_at": "", "approval_ref": "",
            "note": "Template only. The bundler never fills, signs or simulates approval."}


def render_md(s: dict) -> str:
    lines = [f"# Scraper release evidence: {s['status']}", "", f"Bundle `{s['bundle_sha256'][:16]}…`, generated {s['generated_at']}.",
             "Not claimed: " + ", ".join(s["not_claimed"]) + ".", "", "## Blocked gates"]
    lines += [f"- {g['check']}: {g['result']}: {g['detail']}" for g in s["blocked_gates"]] or ["- none"]
    lines += ["", "## Code-complete offline evidence"]
    lines += [f"- {x['artifact']} (#{x['producing_pr']}, {x['contract_version']}): {'verified' if x['verified'] else 'NOT verified'}"
              for x in s["code_complete_offline"]]
    lines += ["", "## Fixture-only evidence"] + [f"- {x['artifact']}: {x['why']}" for x in s["fixture_only_evidence"]]
    lines += ["", "## Owner approvals required"] + [f"- {g['gate']}: {g['why']}" for g in s["owner_approvals_required"]]
    lines += ["", "## Live checks required"] + [f"- {x}" for x in s["live_checks_required"]]
    lines += ["", "## Rollback notes"] + [f"- {x}" for x in s["rollback_notes"]]
    return "\n".join(lines) + "\n"


def verify(bundle: dict, manifest: Any, base: Path) -> dict:
    """Re-hash every artifact and the bundle itself. Any changed byte fails."""
    problems = []
    claimed = dict(bundle)
    if _sha({k: v for k, v in claimed.items() if k != "bundle_sha256"}) != claimed.get("bundle_sha256"):
        problems.append("bundle_manifest_modified")
    if _sha(manifest) != bundle.get("artifact_manifest_sha256"):
        problems.append("artifact_manifest_modified")
    for r in bundle.get("artifacts") or []:
        try:
            actual = _sha_bytes((base / str(r.get("path"))).read_bytes())
        except OSError:
            problems.append(f"artifact_unreadable:{r.get('type')}")
            continue
        if actual != r.get("sha256"):
            problems.append(f"artifact_modified:{r.get('type')}")
    return {"verified": not problems, "problems": problems, "bundle_sha256": bundle.get("bundle_sha256")}


def write_outputs(result: dict, out_dir: Path) -> list[Path]:
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise BundleError(f"refusing to write into {bad}")
    target.mkdir(parents=True, exist_ok=True)
    docs = [json.dumps(result["bundle"], indent=2, ensure_ascii=False) + "\n",
            json.dumps(result["summary"], indent=2, ensure_ascii=False) + "\n", render_md(result["summary"]),
            json.dumps(result["approval_template"], indent=2, ensure_ascii=False) + "\n"]
    paths = []
    for name, text in zip(OUTPUT_FILES, docs):
        p = target / name
        p.write_text(text, encoding="utf-8", newline="\n")
        paths.append(p)
    return paths


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = a.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("bundle")
    b.add_argument("--manifest", required=True, type=Path)
    b.add_argument("--out-dir", required=True, type=Path)
    v = sub.add_parser("verify")
    v.add_argument("--manifest", required=True, type=Path)
    v.add_argument("--bundle", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        base = args.manifest.resolve().parent
        if args.cmd == "verify":
            r = verify(json.loads(args.bundle.read_text(encoding="utf-8")), manifest, base)
            print(json.dumps(r))
            return 0 if r["verified"] else 1
        result = build(manifest, base)
        write_outputs(result, args.out_dir)
    except (BundleError, OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    bd = result["bundle"]
    print(json.dumps({"status": bd["status"], "blocked_gates": [g["check"] for g in bd["blocked_gates"]],
                      "owner_gates": [g["gate"] for g in bd["owner_gates"]], "bundle_sha256": bd["bundle_sha256"]}))
    return 0 if bd["status"] == OWNER_REVIEW else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
