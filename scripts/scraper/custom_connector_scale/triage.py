"""Triage of the 307 rows the owner export tagged `ats_found:<vendor>(unsupported)`. Offline, read-only.

recruitee and personio rows go into DRAFT routing manifests in the same shape as routing.py (ats-routing-manifest-v1,
enabled:false, target null). Every other vendor is excluded with a named blocker. Nothing is fetched, nothing is written
to the registry, scheduled or seed files. Schema: docs/scraper/unsupported-vendor-triage.md.

  python -m scripts.scraper.custom_connector_scale.triage build --sheet-csv EXPORT.csv --out-dir scripts/scraper/custom_connector_scale/routing/unsupported
  python -m scripts.scraper.custom_connector_scale.triage validate --manifest routing/unsupported/recruitee.json [--sheet-csv EXPORT.csv]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

from scripts.scraper.custom_connector_scale import routing

CONTRACT_VERSION = "unsupported-triage-v1"
ROUTED_VENDORS = ("recruitee", "personio", "bamboohr", "keka", "zoho_recruit", "gem")   # adapter exists; drafts only (enabled:false, target null)
# vendor -> (blocker, why). A vendor missing here is a test failure, not a silent bucket.
BLOCKERS = {
    "breezy": ("sample_blocked", "adapter exists; waits for a real captured board sample (docs/scraper/ats-sample-request.md)"),
    "teamtailor": ("sample_blocked", "adapter exists; waits for a real captured board sample (docs/scraper/ats-sample-request.md)"),
    "jazzhr": ("pending_adapter", "adapter only in open #1014"),
    "rippling": ("pending_adapter", "adapter only in open #1017"),
    "oracle": ("pending_adapter", "adapter only in open #1019"),
    "eightfold": ("pending_adapter", "adapter only in open #1019"),
    "freshteam": ("go_ahead_gated", "no connector; the owner's go-ahead comes before any build"),
    "workable": ("validator_banned", "scripts/adapters/workable.ts exists but scripts/test-ingest-board-scale.ts bans workable"),
    "greenhouse": ("export_tagged_unsupported", "the earlier crawl saw greenhouse but tagged it unsupported; no board evidence, "
                                                "so not moved into the greenhouse manifest"),
    "careers_page": ("not_a_vendor", "the tag names no ATS; owner decides whether these join the custom crawl"),
}
NO_CONNECTOR = ("no_connector", "no connector in scripts/adapters and none planned; owner decides")
ROUTED_NOTE = ("The planner validator accepts recruitee/personio enabled:false only with #997 (open; main still bans recruitee). "
               "routing.resolve fills targets only for boards ats_detect calls supported, and it lists recruitee and personio "
               "as unsupported, so these entries stay unresolved until the owner changes that (outside this lane).")
VENDOR_NOTES = {
    "bamboohr": ("scripts/adapters/bamboohr.ts is on main; its fixes are in open #1016. The planner validator on main allows only "
                 "greenhouse/ashby/lever, so no bamboohr planner entry validates until that changes (outside this lane). "
                 "ats_detect lists bamboohr as unsupported, so routing.resolve leaves these entries unresolved."),
    **{v: (f"Owner go-ahead 2026-12-01 20:36 (flags OFF). {f} is on main via #1012 (372bea9f). The planner validator on main "
           "allows only greenhouse/ashby/lever, so no planner entry validates until that changes (outside this lane). "
           f"ats_detect lists {v} as unsupported, so routing.resolve leaves these entries unresolved.{extra}")
       for v, f, extra in (("keka", "scripts/adapters/keka.ts", ""),
                           ("zoho_recruit", "scripts/adapters/zohorecruit.ts", ""),
                           ("gem", "scripts/adapters/gem.ts", " Board-token extraction from gem URLs is in open #1013."))},
}


def vendor_note(vendor: str) -> str:
    return VENDOR_NOTES.get(vendor, ROUTED_NOTE)


def blocker(vendor: str) -> tuple[str, str]:
    return BLOCKERS.get(vendor, NO_CONNECTOR)


def build(rows: list[dict], routed: dict[tuple[str, str], str], input_sha: str | None = None) -> dict:
    manifests = {v: [] for v in ROUTED_VENDORS}
    already, excluded = [], []
    for r in sorted(rows, key=lambda r: int(r["row_number"])):
        kind, vendor = routing.classify(r["ats_classification"].strip())
        if kind != "unsupported":
            continue
        base = {"source_row": int(r["row_number"]), "company_name": r["company_name"], "vendor": vendor}
        if vendor in ROUTED_VENDORS:
            # shortcut: routing._key strips only supported-vendor name suffixes; registry/scheduled/seed hold no recruitee or
            # personio rows today (checked 2026-12-01), strip "(Personio)"/"(Recruitee)" too if that changes.
            hit = routed.get(routing._key(r["company_name"], vendor))
            if hit:
                already.append({**base, "reason": "already_routed", "matched": hit})
            else:
                manifests[vendor].append(routing.new_entry(r, vendor))
        else:
            excluded.append({**base, "blocker": blocker(vendor)[0]})
    files = {v: {"contract_version": routing.CONTRACT_VERSION, "kind": "ats_routing_manifest", "vendor": v, "draft": True,
                 "note": "DRAFT, enabled:false. Not in the registry, scheduled or seed files; not executed. Built from rows "
                         "the export tagged unsupported; targets stay null until the owner's run resolves them.",
                 "vendor_note": vendor_note(v), "input_sha256": input_sha, "count": len(e), "entries": e}
             for v, e in manifests.items()}
    counts: dict[str, int] = {}
    for x in [*already, *excluded, *(e for m in manifests.values() for e in m)]:
        counts[x["vendor"]] = counts.get(x["vendor"], 0) + 1
    by_vendor = {}
    for v, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        if v in ROUTED_VENDORS:
            by_vendor[v] = {"count": n, "disposition": "manifest_routed", "manifest": len(manifests[v]),
                            "already_routed": sum(1 for a in already if a["vendor"] == v), "blocker": None, "why": vendor_note(v)}
        else:
            b, why = blocker(v)
            by_vendor[v] = {"count": n, "disposition": "excluded", "blocker": b, "why": why}
    summary = {"contract_version": CONTRACT_VERSION, "input_sha256": input_sha, "live_fetch": False,
               "unsupported_rows": sum(counts.values()),
               "partition": {"manifest_routed": sum(len(e) for e in manifests.values()), "already_routed": len(already),
                             "excluded": len(excluded)},
               "by_vendor": by_vendor, "already_routed": already, "excluded_rows": excluded}
    return {"manifests": files, "summary": summary}


def validate(manifest: dict, source_rows: dict[int, dict] | None = None) -> list[str]:
    """Same rules as routing.validate, for the routed triage vendors; source vendor tag is `ats_found:<v>(unsupported)`."""
    v = manifest.get("vendor")
    if manifest.get("contract_version") != routing.CONTRACT_VERSION or manifest.get("kind") != "ats_routing_manifest" \
            or v not in ROUTED_VENDORS:
        return ["header: contract_version, kind or vendor wrong"]
    bad = [] if manifest.get("draft") is True and manifest.get("count") == len(manifest.get("entries", [])) else \
        ["header: draft must be true and count must match entries"]
    seen = set()
    for e in manifest.get("entries", []):
        tag = f"row {e.get('source_row')}"
        if tuple(e) != routing.ENTRY_KEYS:
            bad.append(f"{tag}: keys must be exactly {routing.ENTRY_KEYS}")
            continue
        if e["enabled"] is not False:
            bad.append(f"{tag}: enabled must be false")
        if e["vendor"] != v or e["status"] != "unresolved" or e["source_row"] in seen:
            bad.append(f"{tag}: vendor, status or duplicate row wrong")
        seen.add(e["source_row"])
        if any(e[k] is not None for k in ("target", "board_key", "token_evidence", "linked_only", "planner_entry")):
            bad.append(f"{tag}: an unresolved entry carries a target")
        if e["ats_evidence"] != f"ats_classification=ats_found:{v}(unsupported) (owner export, earlier crawl)":
            bad.append(f"{tag}: ats_evidence differs from the stated tag")
        if source_rows is not None:
            src = source_rows.get(e["source_row"])
            if not src or (src["company_name"], src["url"], src["ats_classification"]) != (
                    e["company_name"], e["stated_url"], f"ats_found:{v}(unsupported)"):
                bad.append(f"{tag}: company_name/stated_url/vendor differ from the export")
    return bad


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--sheet-csv", required=True, type=Path)
    b.add_argument("--out-dir", required=True, type=Path)
    v = sub.add_parser("validate")
    v.add_argument("--manifest", required=True, type=Path)
    v.add_argument("--sheet-csv", type=Path)
    a = ap.parse_args(argv)
    if a.cmd == "build":
        if routing._refuse(a.out_dir):
            print(f"error: refusing to write into {a.out_dir}: drafts never go to data/, scripts/config/ or .github/", file=sys.stderr)
            return 2
        res = build(routing.read_export(a.sheet_csv), routing.load_routed(), hashlib.sha256(a.sheet_csv.read_bytes()).hexdigest())
        a.out_dir.mkdir(parents=True, exist_ok=True)
        for vendor, m in res["manifests"].items():
            routing._dump(a.out_dir / f"{vendor}.json", m)
        routing._dump(a.out_dir / "triage_summary.json", res["summary"])
        print(json.dumps({k: res["summary"][k] for k in ("unsupported_rows", "partition")}))
        return 0
    rows = {int(x["row_number"]): x for x in routing.read_export(a.sheet_csv)} if a.sheet_csv else None
    problems = validate(json.loads(a.manifest.read_text(encoding="utf-8")), rows)
    print("\n".join(problems) or "valid")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
