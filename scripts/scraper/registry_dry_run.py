"""Offline registry dry-run planner: verified-board proposals (+ optional discovery) -> owner-reviewable merge plan.

Reads a copy of the registry, #933 proposal waves, optionally #944 career-page discovery and #939 coverage matrix
output, and an owner-approval manifest, all as files. It writes DRY_RUN_ONLY artifacts to --out-dir and never
writes data/ats-company-registry.json, a workflow or a database. Nothing is fetched, verified or enabled: every
proposed registry row is `enabled: false`, and a plan without a valid approval for its exact fingerprint has
`applyable: false` and an empty registry artifact. Imports none of #933/#939/#944; their shapes are checked here.

  python -m scripts.scraper.registry_dry_run --registry data/ats-company-registry.json \
      --registry-schema ats-company-registry-list-v1 --waves out/wave_001.json [--discovery discovery_report.json] \
      [--coverage-matrix ats_coverage_matrix.json] [--approval approval.json] --analysis-date 2026-12-01 --out-dir out/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import ats_detect as ad

CONTRACT_VERSION = "registry-dry-run-v1"
APPROVAL_CONTRACT = "registry-dry-run-approval-v1"
REGISTRY_SCHEMA = "ats-company-registry-list-v1"  # data/ats-company-registry.json: a bare list, no version field
REGISTRY_FIELDS = ("id", "name", "company", "ats", "type", "token", "target", "country_hint", "enabled")
PROPOSAL_CONTRACT = "verified-board-pipeline-v1"   # #933
DISCOVERY_CONTRACT = "career-page-discovery-v1"     # #944
MATRIX_CONTRACT = "ats-coverage-matrix-v1"          # #939
# shortcut: mirrors #933 FIRST_WAVE_CAP / LATER_WAVE_CAP; import them once #933 is on main.
FIRST_WAVE_CAP, LATER_WAVE_CAP = 200, 1000
# Providers this registry carries and board-ingest.yml dispatches. Others (incl. #933's smartrecruiters/workday,
# which live in scripts/scraper/company_seeds.json) are not registry rows.
REGISTRY_PROVIDERS = ("ashby", "greenhouse", "lever")
EVIDENCE_KINDS = ("fixture", "cached_response")
ACTIONS = ("add", "update", "skip", "conflict", "blocked", "invalid")
STATUS = "DRY_RUN_ONLY"
OUTPUT_FILES = ("DRY_RUN_ONLY.plan.json", "DRY_RUN_ONLY.registry.json", "DRY_RUN_ONLY.rollback.json")
REPO = Path(__file__).resolve().parent.parent.parent
REAL_REGISTRY = REPO / "data" / "ats-company-registry.json"
FORBIDDEN_OUT = (REPO / "data", REPO / ".github")
_HEX64 = re.compile(r"^[0-9a-f]{64}$")


class DryRunError(ValueError):
    pass


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def norm_name(name: Any) -> str:
    """NFKC, casefolded, punctuation-insensitive. No suffix stripping: 'Acme' and 'Acme Inc' differ (conservative)."""
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", name if isinstance(name, str) else "").casefold()))


def norm_domain(url: Any) -> str | None:
    """Company website domain. A URL on an ATS host (jobs.ashbyhq.com/acme) says nothing about the company's own
    site, so it has no domain: otherwise every board on the same ATS host would look like one company's domain."""
    d = ad.normalize_url(url)[1] if isinstance(url, str) and url.strip() else None
    if d and any(d == b or d.endswith("." + b) for b in ad.SUPPORTED_BASES):
        return None
    return d


def _when(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        d = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


# ---- input validation ---------------------------------------------------------------------------------

def check_registry(registry: Any, schema: str) -> list[dict]:
    if schema != REGISTRY_SCHEMA:
        raise DryRunError(f"registry schema must be stated as {REGISTRY_SCHEMA}, got {schema!r}")
    if not isinstance(registry, list):
        raise DryRunError("registry must be a JSON list")
    ids, keys = set(), set()
    for i, e in enumerate(registry):
        if not isinstance(e, dict) or set(e) not in (set(REGISTRY_FIELDS), set(REGISTRY_FIELDS) - {"country_hint"}):  # country_hint is optional: the planner never infers it
            raise DryRunError(f"registry[{i}] does not have exactly the fields {REGISTRY_FIELDS}")
        key = (e["ats"], str(e["token"]).casefold())
        if e["id"] in ids or key in keys:
            raise DryRunError(f"registry[{i}] duplicates id or ats/token {key}")
        ids.add(e["id"])
        keys.add(key)
    return registry


def check_versions(waves: list, discovery: Any, matrix: Any) -> dict:
    found = {"dry_run": CONTRACT_VERSION, "registry_schema": REGISTRY_SCHEMA, "proposal": None, "discovery": None, "matrix": None}
    for w in waves:
        if not isinstance(w, dict) or w.get("contract_version") != PROPOSAL_CONTRACT or w.get("kind") != "verified_board_proposal_wave":
            raise DryRunError(f"every wave must be a {PROPOSAL_CONTRACT} verified_board_proposal_wave")
    found["proposal"] = PROPOSAL_CONTRACT if waves else None
    if discovery is not None:
        if not isinstance(discovery, dict) or discovery.get("contract_version") != DISCOVERY_CONTRACT:
            raise DryRunError(f"discovery must be a {DISCOVERY_CONTRACT} discovery_report.json")
        found["discovery"] = DISCOVERY_CONTRACT
    if matrix is not None:
        if not isinstance(matrix, dict) or matrix.get("contract_version") != MATRIX_CONTRACT:
            raise DryRunError(f"coverage matrix must be {MATRIX_CONTRACT}")
        found["matrix"] = MATRIX_CONTRACT
    return found


# ---- candidates -------------------------------------------------------------------------------------------

def _evidence_problems(rec: dict) -> list[str]:
    p = []
    if rec.get("contract_version") != PROPOSAL_CONTRACT:
        p.append("contract_version_mismatch")
    for f in ("provider", "token", "board_url", "board_id"):
        if not isinstance(rec.get(f), str) or not rec[f].strip():
            p.append(f"missing_{f}")
    if rec.get("http_status") != 200:
        p.append("http_status_not_200")
    if type(rec.get("sample_job_count")) is not int or rec["sample_job_count"] < 1:
        p.append("missing_sample_job_evidence")
    if not isinstance(rec.get("evidence_hash"), str) or not _HEX64.match(rec["evidence_hash"]):
        p.append("missing_evidence_hash")
    if rec.get("evidence_kind") not in EVIDENCE_KINDS:
        p.append("unknown_evidence_kind")
    if type(rec.get("source_row")) is not int or rec["source_row"] < 1:
        p.append("missing_source_row")
    if not norm_name(rec.get("company_name")):
        p.append("missing_company_name")
    return p


def proposal_candidate(rec: dict, wave: int) -> dict:
    """One #933 wave record -> normalized candidate with action invalid/blocked or provisional 'eligible'."""
    provider = rec.get("provider").strip().lower() if isinstance(rec.get("provider"), str) else None
    token = rec.get("token").strip().casefold() if isinstance(rec.get("token"), str) else None
    cand = {
        "kind": "verified_board_proposal", "wave": wave,
        "key": f"{provider}:{token}" if provider and token else None,
        "normalized": {"provider": provider, "token": token, "board_url": None,
                       "company_name": norm_name(rec.get("company_name")),
                       "domain": norm_domain(rec.get("original_website_url")),
                       "source_row": rec.get("source_row"), "evidence_hash": rec.get("evidence_hash")},
        "provenance": {"company_name": rec.get("company_name"), "original_website_url": rec.get("original_website_url"),
                       "board_url": rec.get("board_url"), "source_row": rec.get("source_row"),
                       "source_version": rec.get("source_version"), "checked_at": rec.get("checked_at"),
                       "board_id": rec.get("board_id"), "evidence_kind": rec.get("evidence_kind")},
        "evidence": [{"from": "proposal", "record": rec}],
        "action": None, "reasons": [],
    }
    if rec.get("status") != "verified":
        cand.update(action="blocked", reasons=[f"not_verified:{rec.get('status')}"])
        return cand
    problems = _evidence_problems(rec)
    if problems:
        cand.update(action="invalid", reasons=problems)
        return cand
    if provider not in REGISTRY_PROVIDERS:
        cand.update(action="invalid", reasons=[f"unsupported_provider:{provider}"])
        return cand
    det = ad.detect_ats(rec["board_url"])
    if det["status"] != ad.CANDIDATE:
        cand.update(action="invalid", reasons=[f"malformed_board_url:{det['status']}"])
        return cand
    if det["ats"] != provider or str(det["identifiers"].get("token", "")).casefold() != token:
        cand.update(action="invalid", reasons=["board_url_does_not_match_provider_token"])
        return cand
    cand["normalized"]["board_url"] = det["normalized_url"]
    cand["action"] = "eligible"
    return cand


def discovery_candidate(rec: dict) -> dict:
    """#944 records are discovery-only: never add/update, whatever they found."""
    return {"kind": "career_page_discovery", "wave": None, "key": None,
            "normalized": {"company_name": norm_name(rec.get("company_name")),
                           "domain": norm_domain(rec.get("original_website_url")), "source_row": rec.get("source_row")},
            "provenance": {"company_name": rec.get("company_name"), "original_website_url": rec.get("original_website_url"),
                           "source_row": rec.get("source_row"), "source_version": rec.get("source_version"),
                           "discovery_classification": rec.get("classification")},
            "evidence": [{"from": "discovery", "record": rec}],
            "action": "blocked", "reasons": ["discovery_only: needs #883/#933 verified-board evidence"]}


def _registry_row(c: dict) -> dict:
    n = c["normalized"]
    return {"id": f"{n['provider']}-{n['token']}", "name": c["provenance"]["company_name"],
            "company": c["provenance"]["company_name"], "ats": n["provider"], "type": n["provider"],
            "token": n["token"], "target": n["token"], "enabled": False}  # no country_hint: never inferred


def classify(cands: list[dict], registry: list[dict]) -> None:
    """Resolve eligible candidates to add/update/skip/conflict against the registry and each other."""
    by_key = {(e["ats"], str(e["token"]).casefold()): e for e in registry}
    by_name_provider: dict[tuple, list[dict]] = {}
    for e in registry:
        by_name_provider.setdefault((e["ats"], norm_name(e["company"])), []).append(e)
    eligible = [c for c in cands if c["action"] == "eligible"]

    def conflict(c, reason, other):
        c["action"] = "conflict"
        c["reasons"].append(reason)
        if other not in c["evidence"]:
            c["evidence"].append(other)

    # within the plan: same board for different companies, or one domain with different boards
    for i, a in enumerate(eligible):
        for b in eligible[i + 1:]:
            na, nb = a["normalized"], b["normalized"]
            if a["key"] == b["key"] and na["company_name"] != nb["company_name"]:
                conflict(a, "provider_token_conflict", {"from": "proposal", "record": b["evidence"][0]["record"]})
                conflict(b, "provider_token_conflict", {"from": "proposal", "record": a["evidence"][0]["record"]})
            elif a["key"] == b["key"]:
                b["action"], b["reasons"] = "skip", [f"duplicate_proposal_of_row:{na['source_row']}"]
            elif na["domain"] and na["domain"] == nb["domain"]:
                conflict(a, "domain_conflict", {"from": "proposal", "record": b["evidence"][0]["record"]})
                conflict(b, "domain_conflict", {"from": "proposal", "record": a["evidence"][0]["record"]})
    for c in eligible:
        if c["action"] != "eligible":
            continue
        n = c["normalized"]
        existing = by_key.get((n["provider"], n["token"]))
        if existing is not None:
            if norm_name(existing["company"]) != n["company_name"]:
                conflict(c, "company_name_mismatch", {"from": "registry", "record": existing})
            elif existing["type"] != existing["ats"] or existing["target"] != existing["token"]:
                c.update(action="update", reasons=["registry_identity_fields_differ_from_canonical"])
                c["evidence"].append({"from": "registry", "record": existing})
            else:
                c.update(action="skip", reasons=["exact_duplicate_already_registered"])
                c["evidence"].append({"from": "registry", "record": existing})
            continue
        same_company = by_name_provider.get((n["provider"], n["company_name"]), [])
        if same_company:
            for e in same_company:
                conflict(c, "provider_token_conflict", {"from": "registry", "record": e})
            continue
        c.update(action="add", reasons=["verified_proposal_not_in_registry"])


def plan_waves(adds: list[dict]) -> list[dict]:
    ordered = sorted(adds, key=lambda c: (c["normalized"]["source_row"], c["key"]))
    waves, i = [], 0
    while i < len(ordered):
        cap = FIRST_WAVE_CAP if not waves else LATER_WAVE_CAP
        chunk = ordered[i:i + cap]
        keys = [c["key"] for c in chunk]
        waves.append({"wave_id": f"rdw-{len(waves) + 1:03d}-{_sha(keys)[:10]}", "cap": cap, "count": len(chunk), "keys": keys})
        i += cap
    return waves


# ---- approval ---------------------------------------------------------------------------------------------

def check_approval(manifest: Any, plan_fingerprint: str, analysis_date: str) -> dict:
    """approved only for this exact plan, inside its validity window, with every field present. Anything else in the
    manifest (fixture counts, matrix summaries, preflight docs, test results) is listed as ignored."""
    if manifest is None:
        return {"state": "blocked", "problems": ["approval_manifest_missing"], "ignored_fields": []}
    if not isinstance(manifest, dict):
        return {"state": "blocked", "problems": ["approval_manifest_not_an_object"], "ignored_fields": []}
    known = {"contract_version", "scope", "plan_fingerprint", "approved_by", "approved_at", "expires_at", "approval_ref"}
    problems = []
    if manifest.get("contract_version") != APPROVAL_CONTRACT:
        problems.append("approval_contract_mismatch")
    if manifest.get("scope") != "registry_write":
        problems.append("approval_scope_not_registry_write")
    for f in ("approved_by", "approval_ref"):
        if not isinstance(manifest.get(f), str) or not manifest[f].strip():
            problems.append(f"approval_{f}_missing")
    if manifest.get("plan_fingerprint") != plan_fingerprint:
        problems.append("approval_plan_fingerprint_mismatch")
    at, until, now = _when(manifest.get("approved_at")), _when(manifest.get("expires_at")), _when(analysis_date)
    if at is None or until is None:
        problems.append("approval_dates_missing_or_invalid")
    elif now is None:
        problems.append("analysis_date_invalid")
    elif not at <= now <= until:
        problems.append("approval_expired_or_not_yet_valid")
    return {"state": "blocked" if problems else "approved_for_owner_apply", "problems": problems,
            "ignored_fields": sorted(set(manifest) - known)}


# ---- plan ----------------------------------------------------------------------------------------------

def build_plan(registry: list, registry_schema: str, waves: list, analysis_date: str, discovery: Any = None,
               matrix: Any = None, approval: Any = None) -> dict:
    registry = check_registry(registry, registry_schema)
    versions = check_versions(waves, discovery, matrix)
    if _when(analysis_date) is None:
        raise DryRunError("analysis_date must be an ISO date or datetime")
    cands = [proposal_candidate(r, w.get("wave")) for w in sorted(waves, key=lambda w: w.get("wave") or 0)
             for r in w.get("records") or []]
    classify(cands, registry)
    verified_keys = {c["key"] for c in cands if c["action"] in ("add", "update", "skip")}
    for rec in (discovery or {}).get("records") or []:
        d = discovery_candidate(rec)
        boards = [a.get("destination") for a in rec.get("ats_candidates") or []]
        d["provenance"]["superseded_by_verified_proposal"] = sorted(b for b in boards if b in verified_keys)
        cands.append(d)
    cands.sort(key=lambda c: (c["normalized"].get("source_row") if type(c["normalized"].get("source_row")) is int else 0,
                              c["kind"], c["key"] or ""))
    adds = [c for c in cands if c["action"] == "add"]
    updates = [c for c in cands if c["action"] == "update"]
    base_sha = _sha(registry)
    fingerprint = _sha({"base_registry_sha256": base_sha, "versions": versions,
                        "adds": [_registry_row(c) for c in adds], "updates": [c["key"] for c in updates]})
    approval_state = check_approval(approval, fingerprint, analysis_date)
    counts = {a: sum(c["action"] == a for c in cands) for a in ACTIONS}
    reasons: dict[str, int] = {}
    for c in cands:
        if c["action"] in ("conflict", "invalid", "blocked"):
            for r in c["reasons"]:
                reasons[r] = reasons.get(r, 0) + 1
    return {
        "status": STATUS, "contract_version": CONTRACT_VERSION, "versions": versions, "analysis_date": analysis_date,
        "base_registry_sha256": base_sha, "base_registry_entries": len(registry), "plan_fingerprint": fingerprint,
        "approval": approval_state, "applyable": approval_state["state"] == "approved_for_owner_apply",
        "note": "Dry run only. Proposed rows are enabled:false. Nothing is live, verified here, approved or enabled.",
        "summary": {
            "counts": counts, "reasons": dict(sorted(reasons.items())),
            "unsupported_providers": sorted({r.split(":", 1)[1] for c in cands for r in c["reasons"] if r.startswith("unsupported_provider:")}),
            "missing_evidence_rows": sorted(c["normalized"]["source_row"] for c in cands
                                            if any(r.startswith("missing_") or r == "http_status_not_200" for r in c["reasons"])
                                            and type(c["normalized"].get("source_row")) is int),
            "source_rows_by_action": {a: sorted({c["normalized"]["source_row"] for c in cands if c["action"] == a
                                                 and type(c["normalized"].get("source_row")) is int}) for a in ACTIONS},
            "adds_from_fixture_evidence": sum(c["provenance"].get("evidence_kind") == "fixture" for c in adds),
            "coverage_context": (matrix or {}).get("row02", {}).get("counts"),  # context only; never approval
        },
        "waves": plan_waves(adds), "candidates": cands,
    }


def registry_artifact(plan: dict, registry: list) -> dict:
    """Merged registry only when applyable; otherwise entries are withheld. Wrapped in an object so it can never be
    dropped in as the bare-list registry by mistake."""
    entries = None
    if plan["applyable"]:
        upd = {c["key"]: c for c in plan["candidates"] if c["action"] == "update"}
        merged = []
        for e in registry:
            k = f"{e['ats']}:{str(e['token']).casefold()}"
            merged.append({**e, "type": e["ats"], "target": e["token"]} if k in upd else e)
        merged += [_registry_row(c) for c in plan["candidates"] if c["action"] == "add"]
        entries = merged
    return {"status": STATUS, "contract_version": CONTRACT_VERSION, "registry_schema": REGISTRY_SCHEMA,
            "plan_fingerprint": plan["plan_fingerprint"], "base_registry_sha256": plan["base_registry_sha256"],
            "applyable": plan["applyable"], "entries": entries,
            "withheld_reason": None if plan["applyable"] else plan["approval"]["problems"]}


def rollback_artifact(plan: dict, registry: list) -> dict:
    prior = {f"{e['ats']}:{str(e['token']).casefold()}": e for e in registry}
    return {"status": STATUS, "contract_version": CONTRACT_VERSION, "plan_fingerprint": plan["plan_fingerprint"],
            "base_registry_sha256": plan["base_registry_sha256"], "applyable": plan["applyable"],
            "remove": [{"id": f"{c['normalized']['provider']}-{c['normalized']['token']}", "ats": c["normalized"]["provider"],
                        "token": c["normalized"]["token"], "source_row": c["normalized"]["source_row"],
                        "evidence_hash": c["normalized"]["evidence_hash"]} for c in plan["candidates"] if c["action"] == "add"],
            "restore": [prior[c["key"]] for c in plan["candidates"] if c["action"] == "update"]}


def apply_rollback(registry: list[dict], rollback: dict) -> list[dict]:
    """Pure: removes exactly the rows the plan added (id + ats + token + enabled:false) and restores updated rows."""
    remove = {(r["id"], r["ats"], r["token"]) for r in rollback["remove"]}
    restore = {(r["ats"], r["token"]): r for r in rollback["restore"]}
    out = []
    for e in registry:
        if (e.get("id"), e.get("ats"), e.get("token")) in remove and e.get("enabled") is False:
            continue
        out.append(restore.get((e.get("ats"), e.get("token")), e))
    return out


def write_outputs(plan: dict, registry: list, out_dir: Path) -> list[Path]:
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise DryRunError(f"refusing to write into {bad}")
    paths = [target / n for n in OUTPUT_FILES]
    if any(p.resolve() == REAL_REGISTRY.resolve() or p.name == REAL_REGISTRY.name for p in paths):
        raise DryRunError("refusing to target the real registry path")
    target.mkdir(parents=True, exist_ok=True)
    for p, obj in zip(paths, (plan, registry_artifact(plan, registry), rollback_artifact(plan, registry))):
        p.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return paths


def _load(path: Path | None) -> Any:
    return json.loads(path.read_text(encoding="utf-8")) if path else None


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--registry", required=True, type=Path, help="read only")
    a.add_argument("--registry-schema", required=True)
    a.add_argument("--waves", nargs="+", required=True, type=Path)
    a.add_argument("--discovery", type=Path)
    a.add_argument("--coverage-matrix", type=Path)
    a.add_argument("--approval", type=Path)
    a.add_argument("--analysis-date", required=True)
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    if args.out_dir.resolve() == REAL_REGISTRY.resolve() or args.out_dir.name == REAL_REGISTRY.name:
        print("error: refusing to target the real registry path", file=sys.stderr)
        return 2
    try:
        registry = _load(args.registry)
        plan = build_plan(registry, args.registry_schema, [_load(w) for w in args.waves], args.analysis_date,
                          _load(args.discovery), _load(args.coverage_matrix), _load(args.approval))
        write_outputs(plan, registry, args.out_dir)
    except (DryRunError, OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({"status": plan["status"], "applyable": plan["applyable"], "counts": plan["summary"]["counts"],
                      "plan_fingerprint": plan["plan_fingerprint"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
