"""Offline ATS coverage and country-inventory matrix (checklist rows 02, 13, 76 as supplied-export evidence only).
Zero network, no registry, workflow, UI or SQL write. Writes one ats_coverage_matrix.json to --out-dir.

  python -m scripts.scraper.ats_coverage_matrix --csv companies.csv --company-col Company --website-col Website \
      --known-ats-col "Known ATS URL" --country-col Country --country-code-col "Country Code" --source-version sheet-v1 \
      --waves out/vbp/wave_001.json --registry data/ats-company-registry.json [--custom-report out/vbp/custom_pattern_report.json] \
      [--shard-plan out/isp/ingest_scale_plan.json] --analysis-date 2026-11-30 --out-dir out/acm

Company, domain, board and URL-pattern handling is #933's own (verified_board_pipeline.detect / _pattern), so counts
line up with its proposals and custom report. Country comes only from an explicit `country` or `country_code` field;
names map to codes only through fetchers.COUNTRY_NAMES. TLD, domain words, language, logo, name, headquarters and
location are never read. Every count is an inventory of the supplied export, not live coverage or competitor parity.
See docs/proposed/ats_coverage_matrix_schema.md.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import ats_detect as ad
from scripts.scraper import company_sheet_intake as csi
from scripts.scraper import verified_board_pipeline as vbp
from scripts.scraper.fetchers import COUNTRY_NAMES

CONTRACT_VERSION = "ats-coverage-matrix-v1"
COUNT_FIELDS = ("verified_supported", "already_registered", "unverified_candidate", "in_shard_plan", "unsupported_ats", "custom_page",
                "ats_incomplete", "conflicting_ats", "invalid_input", "excluded_duplicate")
UNKNOWN, CONFLICTING = "UNKNOWN", "CONFLICTING"
_CODE_ALIASES = {"UK": "GB"}  # the only non-ISO code in common use; explicit, not inferred
_NAME_TO_CODE = {name.casefold(): code for code, name in COUNTRY_NAMES.items()}
_BUCKET_CLASS = {"unsupported_ats": "unsupported_ats", "custom_or_unknown": "custom_page", "ats_incomplete": "ats_incomplete",
                 "conflicting": "conflicting_ats", "invalid_input": "invalid_input"}
REQUIRED_FIXTURE_CASES = ["listing_200_with_jobs", "listing_200_empty", "404_removed_board", "429_rate_limited", "timeout",
                          "malformed_payload", "pagination_last_page", "job_detail_fields"]
NOT_CLAIMED = ["competitor_coverage", "live_unique_jobs", "percentage_parity", "jobs_target"]


class MatrixError(ValueError):
    pass


def _code(raw: Any) -> str | None:
    v = raw.strip().upper() if isinstance(raw, str) else ""
    v = _CODE_ALIASES.get(v, v)
    return v if re.fullmatch(r"[A-Z]{2}", v) else None


def resolve_country(r: dict) -> tuple[str, str, list[dict]]:
    """(country, status, evidence) from explicit country / country_code fields only."""
    evidence, codes, unrecognized = [], set(), False
    for field in ("country", "country_code"):
        raw = r.get(field)
        if not isinstance(raw, str) or not raw.strip():
            continue
        evidence.append({"field": field, "raw": raw})
        code = _code(raw) or _NAME_TO_CODE.get(" ".join(raw.split()).casefold())
        if code:
            codes.add(code)
        else:
            unrecognized = True
    if len(codes) > 1:
        return CONFLICTING, "conflicting", evidence
    if codes and not unrecognized:
        return codes.pop(), "explicit", evidence
    if codes:  # one recognized value plus an unrecognized one: they cannot be shown to agree
        return CONFLICTING, "conflicting", evidence
    return UNKNOWN, ("unrecognized_value" if evidence else "missing"), evidence


def _shape(det: dict) -> str | None:
    """Observed URL shape: host generalized, first path segment kept, deeper segments as *."""
    parts = urlsplit(det.get("normalized_url") or "")
    host = parts.hostname or ""
    if det["status"] == ad.UNSUPPORTED:
        base = next((b for b in ad.UNSUPPORTED_ATS if host == b or host.endswith("." + b)), host)
        host = base if host == base else f"<sub>.{base}"
    else:
        labels = host.split(".")
        host = f"{labels[0]}.<domain>" if len(labels) > 2 and labels[0] in vbp._CAREER_LABELS else "<domain>"
    segs = [s for s in parts.path.split("/") if s]
    path = "/" if not segs else f"/{segs[0].lower()}" + ("/*" if len(segs) > 1 else "")
    return host + path


def _pattern_det(r: dict, pattern: str) -> dict | None:
    for field in ("website_url", "known_ats_url"):
        raw = r.get(field)
        if isinstance(raw, str) and raw.strip():
            d = ad.detect_ats(raw)
            if d["status"] != ad.CANDIDATE and vbp._pattern(d) == pattern:
                return d
    return None


def _candidate_reason(pattern: str, count: int, min_repeat: int) -> str:
    if pattern == "lookalike_ats_host":
        return "lookalike_host_not_an_adapter"
    if pattern in ("<domain>/", "<domain>/<other>") or pattern.endswith("/<other>"):  # homepage or unrecognized path
        return "no_career_path_evidence"
    return "repeated_explicit_url_evidence" if count >= min_repeat else "below_threshold"


def analyze(rows: list[dict], *, waves: list[dict], registry: list[dict], analysis_date: str, custom_report: Any = None,
            shard_plan: dict | None = None, min_repeat: int = 2) -> dict:
    if not isinstance(analysis_date, str) or not analysis_date.strip():
        raise MatrixError("analysis_date must be supplied by the caller")
    if type(min_repeat) is not int or min_repeat < 1:
        raise MatrixError("min_repeat must be a positive integer")
    companies, duplicates = vbp.detect(rows)
    raw_by_row = {r["source_row"]: r for r in rows}
    registered = {f"{r.get('ats')}:{r.get('token')}".casefold() for r in registry if isinstance(r, dict) and r.get("ats") and r.get("token")}
    verified = {rec["board_id"].casefold() for w in waves for rec in (w.get("records") or [])
                if rec.get("contract_version") == vbp.CONTRACT_VERSION and rec.get("status") == "verified" and isinstance(rec.get("board_id"), str)}
    planned = {e["board_key"] for e in (shard_plan or {}).get("entries") or []}

    cells: dict[tuple[str, str], dict] = {}

    def count(source: str, country: str, field: str) -> None:
        cell = cells.setdefault((source, country), {"source": source, "country": country, **{f: 0 for f in COUNT_FIELDS}})
        cell[field] += 1

    out_companies = []
    groups: dict[str, list[dict]] = {}
    for c in companies:
        country, status, evidence = resolve_country(raw_by_row[c["source_row"]])
        board_key = c["candidates"][0]["board_key"] if c["bucket"] == "supported_candidate" else None
        if board_key:
            cls = "already_registered" if board_key in registered else "verified_supported" if board_key in verified else "unverified_candidate"
            source = c["candidates"][0]["provider"]
            if board_key in planned:
                count(source, country, "in_shard_plan")
        else:
            cls = _BUCKET_CLASS[c["bucket"]]
            pat = c["url_pattern"] or ""
            source = pat[4:] if pat.startswith("ats:") else {"custom_page": "custom", "conflicting_ats": "conflicting",
                                                              "ats_incomplete": "incomplete", "invalid_input": "invalid"}.get(cls, "custom")
        count(source, country, cls)
        if c["url_pattern"]:
            groups.setdefault(c["url_pattern"], []).append(c)
        out_companies.append({"source_row": c["source_row"], "source_version": c["source_version"], "company_name": c["company_name"],
                              "normalized_domain": c["normalized_domain"], "board_key": board_key, "inventory_class": cls, "source": source,
                              "url_pattern": c["url_pattern"], "country": country, "country_status": status, "country_evidence": evidence,
                              "merged_rows": c["merged_rows"]})
    out_duplicates = []
    for d in duplicates:
        country, status, evidence = resolve_country(raw_by_row[d["source_row"]])
        count("duplicate", country, "excluded_duplicate")
        out_duplicates.append({**d, "country": country, "country_status": status, "country_evidence": evidence})

    matrix = sorted(cells.values(), key=lambda x: (x["source"], x["country"]))
    by_country: dict[str, dict] = {}
    for cell in matrix:
        tot = by_country.setdefault(cell["country"], {"country": cell["country"], **{f: 0 for f in COUNT_FIELDS}})
        for f in COUNT_FIELDS:
            tot[f] += cell[f]
    countries = sorted(by_country.values(), key=lambda t: (t["country"] in (CONFLICTING, UNKNOWN), t["country"]))

    pattern_groups, candidates = [], []
    for pattern, members in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        rows_ = sorted(m["source_row"] for m in members)
        reason = _candidate_reason(pattern, len(members), min_repeat)
        pattern_groups.append({"pattern": pattern, "count": len(members), "source_rows": rows_[:20], "is_adapter_candidate": reason == "repeated_explicit_url_evidence",
                               "candidate_reason": reason})
        if reason != "repeated_explicit_url_evidence":
            continue
        shapes = sorted({s for m in members if (d := _pattern_det(raw_by_row[m["source_row"]], pattern)) and (s := _shape(d))})
        vendor = pattern[4:] if pattern.startswith("ats:") else None
        candidates.append({
            "pattern": pattern, "example_source_rows": rows_[:5], "observed_url_shapes": shapes[:10], "provider_family": vendor,
            "count": len(members), "confidence": "vendor_host_repeated" if vendor else "url_shape_repeated",
            "unknowns": (["public_api_or_feed_availability", "pagination", "job_detail_fields", "terms_and_robots"] if vendor else
                         ["underlying_ats_or_cms", "html_structure_stability", "pagination", "terms_and_robots"]),
            "required_fixture_cases": REQUIRED_FIXTURE_CASES, "adapter_built": False, "works_live": "unknown", "contract_version": CONTRACT_VERSION})

    recomputed = {g["pattern"]: g["count"] for g in vbp.custom_report(companies)}
    if custom_report is None:
        report_check = {"supplied": False, "matches": None, "differences": []}
    else:
        supplied_groups = custom_report.get("groups") if isinstance(custom_report, dict) else custom_report
        supplied = {g.get("pattern"): g.get("count") for g in supplied_groups or [] if isinstance(g, dict)}
        diffs = [{"pattern": p, "supplied": supplied.get(p), "recomputed": recomputed.get(p)}
                 for p in sorted(set(supplied) | set(recomputed)) if supplied.get(p) != recomputed.get(p)]
        report_check = {"supplied": True, "matches": not diffs, "differences": diffs}

    unknown_rows = sorted(c["source_row"] for c in out_companies if c["country"] == UNKNOWN)
    gap_countries = sorted(({"country": t["country"], "unsupported_or_custom": t["unsupported_ats"] + t["custom_page"]}
                            for t in countries if t["country"] not in (UNKNOWN, CONFLICTING) and t["unsupported_ats"] + t["custom_page"]),
                           key=lambda x: (-x["unsupported_or_custom"], x["country"]))
    totals = {f: sum(t[f] for t in countries) for f in COUNT_FIELDS}
    return {
        "contract_version": CONTRACT_VERSION, "proposal_contract_version": vbp.CONTRACT_VERSION, "analysis_date": analysis_date,
        "live_coverage_claim": False, "note": "Supplied-export inventory only: not live coverage, live job totals or competitor parity.",
        "inputs": {"rows": len(rows), "companies": len(companies), "duplicates": len(duplicates), "verified_proposals": len(verified),
                   "registry_boards": len(registered), "shard_plan_boards": len(planned), "min_repeat": min_repeat},
        "companies": out_companies, "duplicates": out_duplicates, "matrix": matrix,
        "unknown_country": {"companies": len(unknown_rows), "source_rows": unknown_rows},
        "row02": {"label": "supplied_export_inventory", "export_versions": sorted({c["source_version"] for c in companies}),
                  "counts": {"companies": len(companies), "verified_supported_new": totals["verified_supported"],
                             "already_registered": totals["already_registered"], "unverified_candidate": totals["unverified_candidate"],
                             "unsupported_ats": totals["unsupported_ats"], "custom_page": totals["custom_page"],
                             "excluded_duplicate": totals["excluded_duplicate"]},
                  "not_claimed": NOT_CLAIMED},
        "row13": {"countries": countries, "dropdown_action": "out_of_scope", "sql": "out_of_scope",
                  "note": "Inventory for a later dropdown decision by the frontend/backend lane; nothing here changes it."},
        "row76": {"pattern_groups": pattern_groups, "adapter_candidates": candidates},
        "custom_report_check": report_check,
        "coverage_gap_summary": {"top_unsupported_patterns": [{"pattern": g["pattern"], "count": g["count"]} for g in pattern_groups[:5]],
                                 "countries_by_gap": gap_countries[:10], "unknown_country_companies": len(unknown_rows),
                                 "conflicting_country_companies": sum(c["country"] == CONFLICTING for c in out_companies),
                                 "live_coverage_claim": False},
    }


def rows_from_csv(path: Path, cols: dict[str, str | None], source_version: str) -> list[dict]:
    mapping = {"company": cols["company"], "website": cols.get("website"), "careers": cols.get("known"),
               "country": cols.get("country"), "country_code": cols.get("country_code")}
    _, raw = csi.read_rows(path, {k: v for k, v in mapping.items() if v})
    out = []
    for n, _lines, rec in raw:
        r = {"source_row": n, "source_version": source_version, "company_name": rec.get("company", ""), "website_url": rec.get("website", ""),
             "known_ats_url": rec.get("careers", ""), "country": rec.get("country", ""), "country_code": rec.get("country_code", "")}
        if rec.get("_shape"):
            r["_shape"] = rec["_shape"]
        out.append(r)
    return out


def write_matrix(result: dict, out_dir: Path) -> Path:
    target = Path(out_dir).resolve()
    for bad in vbp.FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise MatrixError(f"refusing to write into {bad}")
    target.mkdir(parents=True, exist_ok=True)
    path = target / "ats_coverage_matrix.json"
    path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path


def _load(path: Path | None, default: Any) -> Any:
    return json.loads(path.read_text(encoding="utf-8")) if path else default


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--csv", required=True, type=Path)
    a.add_argument("--company-col", required=True)
    a.add_argument("--website-col")
    a.add_argument("--known-ats-col")
    a.add_argument("--country-col")
    a.add_argument("--country-code-col")
    a.add_argument("--source-version", required=True)
    a.add_argument("--waves", nargs="*", default=[], type=Path)
    a.add_argument("--registry", type=Path)
    a.add_argument("--custom-report", type=Path)
    a.add_argument("--shard-plan", type=Path)
    a.add_argument("--analysis-date", required=True)
    a.add_argument("--min-repeat", type=int, default=2)
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        rows = rows_from_csv(args.csv, {"company": args.company_col, "website": args.website_col, "known": args.known_ats_col,
                                        "country": args.country_col, "country_code": args.country_code_col}, args.source_version)
        result = analyze(rows, waves=[_load(p, {}) for p in args.waves], registry=_load(args.registry, []), analysis_date=args.analysis_date,
                         custom_report=_load(args.custom_report, None), shard_plan=_load(args.shard_plan, None), min_repeat=args.min_repeat)
        write_matrix(result, args.out_dir)
    except (MatrixError, vbp.PipelineError, csi.MappingError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result["row02"]["counts"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
