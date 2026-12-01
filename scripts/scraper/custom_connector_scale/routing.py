"""DRAFT routing manifests (ats-routing-manifest-v1) for custom_or_unknown rows that an earlier owner crawl found on a
supported ATS (ashby, greenhouse, lever, smartrecruiters). Offline, read-only; never fetches, never writes the registry,
scheduled or seed files, and every entry is enabled:false. Schema: docs/scraper/ats-routing-manifest-schema.md.

The export states the vendor (ats_classification) and the company's own URL, never a board token. So a built entry is
`unresolved` with target null. A token is filled only by `resolve`, from ats_discovery's reading of the page the owner
fetched at the stated URL; nothing is guessed from the company name.

  python -m scripts.scraper.custom_connector_scale.routing build --sheet-csv EXPORT.csv --out-dir scripts/scraper/custom_connector_scale/routing
  python -m scripts.scraper.custom_connector_scale.routing resolve --manifest routing/ashby.json --discovery discovery.json --out resolved_ashby.json
  python -m scripts.scraper.custom_connector_scale.routing validate --manifest routing/ashby.json [--sheet-csv EXPORT.csv]
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
from pathlib import Path

from scripts.scraper.company_sheet_intake import name_key

CONTRACT_VERSION = "ats-routing-manifest-v1"
VENDORS = ("ashby", "greenhouse", "lever", "smartrecruiters")
ENTRY_KEYS = ("source_row", "company_name", "vendor", "stated_url", "ats_evidence", "status", "reason", "target", "board_key",
              "token_evidence", "linked_only", "planner_entry", "enabled")
PLANNER_KEYS = ("id", "name", "type", "target", "enabled")
STATUSES = ("unresolved", "resolved_unverified")
REPO = Path(__file__).resolve().parents[3]
# Read-only: rows already routed to the same vendor are excluded, not duplicated.
ROUTED_SOURCES = (("data/ats-company-registry.json", "name", "ats"), ("scripts/config/companies-scheduled.json", "name", "type"),
                  ("scripts/config/companies-seed.json", "name", "type"))
FORBIDDEN_OUT = (REPO / "data", REPO / ".github", REPO / "scripts" / "config")
VENDOR_NOTES = {"smartrecruiters": "The TS planner validator (scripts/test-ingest-board-scale.ts) bans smartrecruiters; the "
                                   "Python engine has a fetcher. Which pipeline takes these rows is the owner's call."}
_SUFFIX = re.compile(r"\s*\((?:greenhouse|ashby|lever|smartrecruiters)\)\s*$", re.IGNORECASE)


def _key(name: str | None, vendor: str | None) -> tuple[str, str]:
    return name_key(_SUFFIX.sub("", name or "")), (vendor or "").lower()


def load_routed(repo: Path = REPO) -> dict[tuple[str, str], str]:
    out: dict[tuple[str, str], str] = {}
    for rel, name_field, vendor_field in ROUTED_SOURCES:
        for rec in json.loads((repo / rel).read_text(encoding="utf-8")):
            out.setdefault(_key(rec.get(name_field), rec.get(vendor_field)), f"{rel}#{rec.get('id') or rec.get('token')}")
    return out


def read_export(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))
    if not rows or any(c not in rows[0] for c in ("company_name", "url", "row_number", "ats_classification")):
        raise ValueError("export needs company_name, url, row_number, ats_classification")
    return rows


def classify(cls: str) -> tuple[str, str | None]:
    """('supported', vendor) | ('workday', None) | ('unsupported', vendor) | ('not_ats', None)."""
    if not cls.startswith("ats_found:"):
        return "not_ats", None
    v = cls.split(":", 1)[1]
    if v in VENDORS:
        return "supported", v
    if v == "workday":
        return "workday", None
    return "unsupported", v.replace("(unsupported)", "")


def new_entry(row: dict, vendor: str) -> dict:
    return {"source_row": int(row["row_number"]), "company_name": row["company_name"], "vendor": vendor, "stated_url": row["url"],
            "ats_evidence": f"ats_classification={row['ats_classification']} (owner export, earlier crawl)", "status": "unresolved",
            "reason": "missing_token: the export states the vendor and the company URL, not the board", "target": None,
            "board_key": None, "token_evidence": None, "linked_only": None, "planner_entry": None, "enabled": False}


def build(rows: list[dict], routed: dict[tuple[str, str], str], input_sha: str | None = None) -> dict:
    manifests = {v: [] for v in VENDORS}
    already, workday, unsupported = [], 0, {}
    for r in sorted(rows, key=lambda r: int(r["row_number"])):
        kind, vendor = classify(r["ats_classification"].strip())
        if kind == "workday":
            workday += 1
        elif kind == "unsupported":
            unsupported[vendor] = unsupported.get(vendor, 0) + 1
        elif kind == "supported":
            hit = routed.get(_key(r["company_name"], vendor))
            if hit:
                already.append({"source_row": int(r["row_number"]), "company_name": r["company_name"], "vendor": vendor,
                                "reason": "already_routed", "matched": hit})
            else:
                manifests[vendor].append(new_entry(r, vendor))
    files = {v: {"contract_version": CONTRACT_VERSION, "kind": "ats_routing_manifest", "vendor": v, "draft": True,
                 "note": "DRAFT, enabled:false. Not in the registry, scheduled or seed files; not executed. Targets are "
                         "unresolved until `resolve` reads ats_discovery output for pages the owner fetched.",
                 "vendor_note": VENDOR_NOTES.get(v), "input_sha256": input_sha, "count": len(e), "entries": e}
             for v, e in manifests.items()}
    supported = sum(len(e) for e in manifests.values()) + len(already)
    summary = {"contract_version": CONTRACT_VERSION, "input_sha256": input_sha, "live_fetch": False,
               "supported_rows": supported, "manifest_counts": {v: len(e) for v, e in manifests.items()},
               "excluded": {"already_routed": len(already)}, "already_routed": already,
               "out_of_scope": {"workday": {"count": workday, "reason": "backend lane owns Workday"},
                                "unsupported": {"count": sum(unsupported.values()), "by_vendor": dict(sorted(unsupported.items())),
                                                "reason": "no connector, or connector awaiting real samples / owner go-ahead"}}}
    return {"manifests": files, "summary": summary}


def validate(manifest: dict, source_rows: dict[int, dict] | None = None) -> list[str]:
    """Problems with one manifest; empty means valid. With source_rows, stated fields must equal the export verbatim."""
    bad = []
    v = manifest.get("vendor")
    if manifest.get("contract_version") != CONTRACT_VERSION or manifest.get("kind") != "ats_routing_manifest" or v not in VENDORS:
        return ["header: contract_version, kind or vendor wrong"]
    if manifest.get("draft") is not True or manifest.get("count") != len(manifest.get("entries", [])):
        bad.append("header: draft must be true and count must match entries")
    seen = set()
    for e in manifest.get("entries", []):
        tag = f"row {e.get('source_row')}"
        if tuple(e) != ENTRY_KEYS:
            bad.append(f"{tag}: keys must be exactly {ENTRY_KEYS}")
            continue
        if e["enabled"] is not False:
            bad.append(f"{tag}: enabled must be false")
        if e["vendor"] != v or e["status"] not in STATUSES:
            bad.append(f"{tag}: vendor or status wrong")
        if e["source_row"] in seen:
            bad.append(f"{tag}: duplicate row")
        seen.add(e["source_row"])
        if e["status"] == "unresolved" and any(e[k] is not None for k in ("target", "board_key", "token_evidence", "planner_entry")):
            bad.append(f"{tag}: an unresolved entry carries a target")
        if e["status"] == "resolved_unverified":
            p = e["planner_entry"] or {}
            if not (isinstance(e["target"], str) and e["target"] and e["token_evidence"] and tuple(p) == PLANNER_KEYS
                    and p == {"id": f"{v}-{e['target']}", "name": e["company_name"], "type": v, "target": e["target"], "enabled": False}):
                bad.append(f"{tag}: resolved entry needs a stated target, evidence and an enabled:false planner entry")
        if source_rows is not None:
            src = source_rows.get(e["source_row"])
            if not src or (src["company_name"], src["url"], src["ats_classification"]) != (
                    e["company_name"], e["stated_url"], f"ats_found:{v}"):
                bad.append(f"{tag}: company_name/stated_url/vendor differ from the export")
    return bad


def resolve(manifest: dict, discovery: dict) -> dict:
    """Fill targets from ats_discovery results (one per source_row). Only a single supported board of the manifest's own
    vendor resolves an entry; everything stays enabled:false and unverified."""
    results = {r["source_row"]: r for r in discovery.get("results", [])}
    out = []
    for e in manifest["entries"]:
        e = dict(e)
        r = results.get(e["source_row"])
        if e["status"] != "unresolved":
            pass
        elif r is None:
            e["reason"] = "missing_token: no discovery result for this row"
        elif r["status"] != "found":
            e["reason"] = f"missing_token: discovery {r['status']}: {r['reason']}"
        elif r["boards"][0]["ats"] != e["vendor"] or r["boards"][0]["support"] != "supported":
            e["reason"] = f"vendor_mismatch: page links {r['boards'][0]['board_key']}, export says {e['vendor']}"
        else:
            b = r["boards"][0]
            e.update(status="resolved_unverified", reason=r["reason"], target=b["identifiers"]["token"], board_key=b["board_key"],
                     token_evidence=[x["url"] for x in b["evidence"]], linked_only=b["linked_only"],
                     planner_entry={"id": f"{e['vendor']}-{b['identifiers']['token']}", "name": e["company_name"],
                                    "type": e["vendor"], "target": b["identifiers"]["token"], "enabled": False})
        out.append(e)
    return {**manifest, "entries": out, "resolved": sum(1 for e in out if e["status"] == "resolved_unverified")}


def _dump(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")


def _refuse(path: Path) -> bool:
    p = path.resolve()
    return any(p == b or b in p.parents for b in FORBIDDEN_OUT)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--sheet-csv", required=True, type=Path)
    b.add_argument("--out-dir", required=True, type=Path)
    r = sub.add_parser("resolve")
    r.add_argument("--manifest", required=True, type=Path)
    r.add_argument("--discovery", required=True, type=Path, help="output of: python -m scripts.scraper.ats_discovery discover")
    r.add_argument("--out", required=True, type=Path)
    v = sub.add_parser("validate")
    v.add_argument("--manifest", required=True, type=Path)
    v.add_argument("--sheet-csv", type=Path)
    a = ap.parse_args(argv)
    target = a.out_dir if a.cmd == "build" else a.out if a.cmd == "resolve" else None
    if target is not None and _refuse(target):
        print(f"error: refusing to write into {target}: drafts never go to data/, scripts/config/ or .github/", file=sys.stderr)
        return 2
    if a.cmd == "build":
        res = build(read_export(a.sheet_csv), load_routed(), hashlib.sha256(a.sheet_csv.read_bytes()).hexdigest())
        a.out_dir.mkdir(parents=True, exist_ok=True)
        for vendor, m in res["manifests"].items():
            _dump(a.out_dir / f"{vendor}.json", m)
        _dump(a.out_dir / "routing_summary.json", res["summary"])
        print(json.dumps({k: res["summary"][k] for k in ("supported_rows", "manifest_counts", "excluded")}))
        return 0
    manifest = json.loads(a.manifest.read_text(encoding="utf-8"))
    if a.cmd == "resolve":
        _dump(a.out, resolve(manifest, json.loads(a.discovery.read_text(encoding="utf-8"))))
        return 0
    rows = {int(x["row_number"]): x for x in read_export(a.sheet_csv)} if a.sheet_csv else None
    problems = validate(manifest, rows)
    print("\n".join(problems) or "valid")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
