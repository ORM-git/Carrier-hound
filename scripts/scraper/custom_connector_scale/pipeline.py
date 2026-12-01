"""Offline end-to-end dry run of the careers_page lane (custom-pipeline-dryrun-v1), over SYNTHETIC fixtures only:

  discovery candidates -> fixture "fetch" -> #991 extraction (harness.run_site, as-is) -> honesty check -> DRAFT manifest
  rows (enabled:false) or crawl-ledger-v1 failure records.

Every stage reads corpus.SITES (#999) plus EXTRA_SITES below; nothing is fetched and nothing touches the registry,
scheduled or seed files. Doc: docs/scraper/pipeline-dry-run.md.

  python -m scripts.scraper.custom_connector_scale.pipeline            # rewrite pipeline_dryrun.json
  python -m scripts.scraper.custom_connector_scale.pipeline --check    # exit 1 if the committed artifact is stale
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

from scripts.scraper.custom_connector import connector as cc
from scripts.scraper.custom_connector_scale import corpus, discovery, harness, shards

CONTRACT_VERSION = "custom-pipeline-dryrun-v1"
OUT = Path(__file__).resolve().parent / "pipeline_dryrun.json"
MANIFEST_KEYS = ("source_row", "domain", "board", "stated_url", "status", "row", "enabled")
# SYNTHETIC: the corpus has no unreachable host, so one is added here. fetch_error stands for the owner's fetcher failing.
EXTRA_SITES = [{"family": "unreachable", "board": "pine", "fetch_error": "connect: synthetic DNS failure",
                "profile": corpus._profile("pine", "pine.example", ["/careers"], strategies=["html"], html=corpus.HTML_LIST),
                "pages": {}, "robots": (None, ""), "expect": {"status": "unreachable", "jobs": []}}]


def sites() -> list[dict]:
    return [*corpus.SITES, *EXTRA_SITES]


def stated_url(site: dict) -> str:
    p = site["profile"]
    return p["startUrls"][0] if p else next(iter(site["pages"]))


def honest(site: dict, rows: list[dict]) -> list[str]:
    """Rows must equal the hand-derived expect (FIELD_KEYS the page states) and carry no key outside ROW_KEYS."""
    bad = [f"{site['board']}: key {k} not in ROW_KEYS" for r in rows for k in r if k not in cc.ROW_KEYS]
    got = [{k: r[k] for k in cc.FIELD_KEYS if k in r} for r in rows]
    if got != site["expect"]["jobs"]:
        bad.append(f"{site['board']}: rows differ from the fields the page states")
    return bad


def run(all_sites: list[dict] | None = None) -> dict:
    all_sites = sites() if all_sites is None else all_sites
    # stage 1: discovery over the stated URLs, as the export would state them
    companies = [{"source_row": i + 2, "company_name": s["board"].title(), "bucket": "custom_or_unknown",
                  "normalized_domain": urlsplit(stated_url(s)).hostname, "normalized_website": stated_url(s),
                  "prior_classification": "custom_no_ats_detected"} for i, s in enumerate(all_sites)]
    disc = discovery.generate(companies)
    by_domain = {d["domain"]: d for d in disc["domains"]}
    plan = shards.build(sorted(by_domain), "synthetic")
    shard_of = {d: s for s in plan for d in s["domains"]}
    manifest, ledger, stage = [], [], {"fetched": 0, "unreachable": 0, "extracted": 0, "unsupported": 0, "rows_extracted": 0,
                                       "rows_honest": 0, "sites_failed_honesty": 0, "known_limit_held": 0}
    for c, s in zip(companies, all_sites):
        dom = by_domain[c["normalized_domain"]]

        def fail(outcome: str, detail: str, http_status=None):
            ledger.append({"ledger": shards.LEDGER_VERSION, "input_sha256": "synthetic", "shard": shard_of[dom["domain"]]["shard"],
                           "domain": dom["domain"], "attempt": 1, "outcome": outcome, "retryable": shards.OUTCOMES[outcome],
                           "last_url": c["normalized_website"], "http_status": http_status, "detail": detail, "at": None})
        # stage 2: fixture fetch
        if s.get("fetch_error"):
            stage["unreachable"] += 1
            fail("unreachable", s["fetch_error"])
            continue
        stage["fetched"] += 1
        # stage 3: extraction, #991 as-is
        r = harness.run_site(s)
        stage[r["status"]] += 1
        if r["status"] != "extracted":
            robots_blocked = bool(r.get("plan", {}).get("blocked")) and not r.get("plan", {}).get("fetch")
            fail("blocked_by_robots" if robots_blocked else "not_found", r["reason"])
            continue
        rows = [j["row"] for j in r["jobs"]]
        stage["rows_extracted"] += len(rows)
        # stage 4: honesty; a known parser limit is held back even when it matches its (wrong-by-design) expectation
        problems = honest(s, rows)
        if problems:
            stage["sites_failed_honesty"] += 1
            fail("error", "honesty check failed: " + "; ".join(problems))
            continue
        if s["expect"].get("knownLimit"):
            stage["known_limit_held"] += 1
            fail("error", "malformed markup, held back: " + s["expect"]["knownLimit"])
            continue
        stage["rows_honest"] += len(rows)
        # stage 5: DRAFT manifest rows
        manifest += [{"source_row": c["source_row"], "domain": dom["domain"], "board": s["board"], "stated_url": c["normalized_website"],
                      "status": "draft_unverified", "row": row, "enabled": False} for row in rows]
    outcomes: dict[str, int] = {}
    for rec in ledger:
        outcomes[rec["outcome"]] = outcomes.get(rec["outcome"], 0) + 1
    counts = {"sites_in": len(all_sites), "discovery": {"domains_with_candidates": len(disc["domains"]),
                                                        "candidates": disc["summary"]["candidates"],
                                                        "stated_url_is_candidate": sum(
                                                            1 for c in companies if c["normalized_website"] in
                                                            {x["url"] for x in by_domain[c["normalized_domain"]]["candidates"]})},
              **stage, "manifest_rows": len(manifest), "ledger_records": len(ledger), "ledger_by_outcome": dict(sorted(outcomes.items()))}
    return {"contract_version": CONTRACT_VERSION, "synthetic": True, "live_fetch": False, "executed": False,
            "counts": counts, "manifest": manifest, "ledger": ledger}


def validate_manifest(rows: list[dict]) -> list[str]:
    bad = []
    for i, m in enumerate(rows):
        if set(m) != set(MANIFEST_KEYS):  # set, not order: the artifact is rendered with sort_keys
            bad.append(f"manifest {i}: keys must be exactly {MANIFEST_KEYS}")
            continue
        if m["enabled"] is not False or m["status"] != "draft_unverified":
            bad.append(f"manifest {i}: must be enabled:false draft_unverified")
        if any(k not in cc.ROW_KEYS for k in m["row"]):
            bad.append(f"manifest {i}: row key outside ROW_KEYS")
    return bad


def render(result: dict) -> str:
    return json.dumps(result, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="fail if the committed artifact differs from a fresh run")
    a = ap.parse_args(argv)
    text = render(run())
    if a.check:
        same = OUT.exists() and OUT.read_text(encoding="utf-8") == text
        print("pipeline_dryrun.json is current" if same else "pipeline_dryrun.json is stale: rerun without --check")
        return 0 if same else 1
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(json.dumps(json.loads(text)["counts"], sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
