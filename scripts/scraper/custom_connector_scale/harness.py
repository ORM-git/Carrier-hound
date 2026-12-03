"""Offline scale harness for the #991 custom connector (custom-connector-v1). Runs connector.extract_site, imported
as-is, over the SYNTHETIC corpus and writes a per-family coverage report. Every number in the report is counted from
those runs; nothing is estimated. Never fetches: pages come from corpus.py.

  python -m scripts.scraper.custom_connector_scale.harness            # rewrite coverage_report.json
  python -m scripts.scraper.custom_connector_scale.harness --check    # exit 1 if the committed report is stale
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from scripts.scraper.custom_connector import connector as cc
from scripts.scraper.custom_connector_scale import corpus

REPORT = Path(__file__).resolve().parent / "coverage_report.json"


def run_site(site: dict) -> dict:
    status, text = site["robots"]
    return cc.extract_site(site["profile"], site["pages"], cc.Robots(status, text))


def build_report(sites: list[dict] | None = None) -> dict:
    sites = corpus.SITES if sites is None else sites
    fams: dict[str, dict] = {}
    per_site = []
    for s in sites:
        r = run_site(s)
        rows = [j["row"] for j in r["jobs"]]
        f = fams.setdefault(s["family"], {"sites": 0, "extracted": 0, "unsupported": 0, "unsupportedReasons": {},
                                          "strategyUsed": {}, "jobsFound": 0, "droppedWithoutTitleOrUrl": 0,
                                          "fieldsFilled": dict.fromkeys(cc.FIELD_KEYS, 0),
                                          "fieldsAbsent": dict.fromkeys(cc.FIELD_KEYS, 0), "plannedFetches": 0, "blocked": 0})
        f["sites"] += 1
        f[r["status"]] += 1
        if r["status"] == "unsupported":
            f["unsupportedReasons"][r["reason"]] = f["unsupportedReasons"].get(r["reason"], 0) + 1
        else:
            f["strategyUsed"][r["strategyUsed"]] = f["strategyUsed"].get(r["strategyUsed"], 0) + 1
            f["droppedWithoutTitleOrUrl"] += r["report"]["droppedWithoutTitleOrUrl"]
        f["jobsFound"] += len(rows)
        for k in cc.FIELD_KEYS:
            n = sum(1 for row in rows if k in row)
            f["fieldsFilled"][k] += n
            f["fieldsAbsent"][k] += len(rows) - n
        if "plan" in r:
            f["plannedFetches"] += len(r["plan"]["fetch"])
            f["blocked"] += len(r["plan"]["blocked"])
        per_site.append({"family": s["family"], "board": s["board"], "status": r["status"], "reason": r.get("reason"),
                         "strategyUsed": r.get("strategyUsed"), "jobsFound": len(rows),
                         "fieldsFilled": sorted({k for row in rows for k in cc.FIELD_KEYS if k in row}),
                         "knownLimit": s["expect"].get("knownLimit")})
    totals = {"sites": len(per_site), "extracted": sum(f["extracted"] for f in fams.values()),
              "jobsFound": sum(f["jobsFound"] for f in fams.values())}
    return {"contractVersion": cc.CONTRACT_VERSION, "synthetic": True, "liveFetch": False,
            "note": "Counted from connector.extract_site runs over the SYNTHETIC corpus in corpus.py. The family mix is an "
                    "agent-authored sample, not the population's measured mix; coverage on real sites is what the live run measures.",
            "families": {k: fams[k] for k in corpus.FAMILIES if k in fams}, "totals": totals, "sites": per_site}


def render(report: dict) -> str:
    return json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="fail if the committed report differs from a fresh run")
    a = ap.parse_args(argv)
    text = render(build_report())
    if a.check:
        same = REPORT.exists() and REPORT.read_text(encoding="utf-8") == text
        print("coverage_report.json is current" if same else "coverage_report.json is stale: rerun without --check")
        return 0 if same else 1
    REPORT.write_text(text, encoding="utf-8")
    print(f"wrote {REPORT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
