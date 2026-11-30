"""Offline verified-board pipeline: company export rows -> detected ATS board -> verification plan -> evidence check ->
proposal waves. Zero network, no registry, no workflow, no database. Writes only to --out-dir.

  python -m scripts.scraper.verified_board_pipeline --csv companies.csv --company-col Company --website-col Website \
      --known-ats-col "Known ATS URL" --source-version sheet-2026-11-30 --evidence evidence.json \
      --checked-at 2026-11-30T00:00:00Z --out-dir out/vbp [--checkpoint out/vbp/checkpoint.json] [--limit 500]

Reuses ats_detect (#882) for URL normalization and the five supported families (Greenhouse, Lever, Ashby,
SmartRecruiters, Workday), company_sheet_intake.read_rows for the CSV export, and board_verify (#883) for connector
hosts and for counting usable postings in a cached response body. A board is "verified" here only when the caller
supplies fixture or cached-response evidence with provider, token, board URL, HTTP 200 and a positive sample job
count. A proposal wave is a file for review: nothing is added to the registry, enabled or fetched.
See docs/proposed/verified_board_pipeline_schema.md for the output schema.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import ats_detect as ad
from scripts.scraper import board_verify as bv
from scripts.scraper import company_sheet_intake as csi

CONTRACT_VERSION = "verified-board-pipeline-v1"
FIRST_WAVE_CAP = 200
LATER_WAVE_CAP = 1000
DEFAULT_BATCH_SIZE = 50
EVIDENCE_KINDS = ("fixture", "cached_response")
SUPPORTED = ("greenhouse", "lever", "ashby", "smartrecruiters", "workday")
RETRY_POLICY = {"max_attempts": 3, "retry_on": ["429", "5xx", "transport_error"], "never_retry_on": ["404"],
                "backoff": "exponential", "base_delay_seconds": 2.0, "cooldown_seconds_after_429": 300, "honor_retry_after": True}
POLITENESS = {"max_in_flight_per_host": 1, "min_interval_seconds": {"default": 1.0, "workday": 2.0}}
REPO = Path(__file__).resolve().parent.parent.parent
FORBIDDEN_OUT = (REPO / "data", REPO / ".github")

_NO_CANDIDATE_BUCKET = {ad.INCOMPLETE: "ats_incomplete", ad.UNSUPPORTED: "unsupported_ats", ad.LOOKALIKE: "custom_or_unknown",
                        ad.WEBSITE: "custom_or_unknown", ad.AMBIGUOUS: "invalid_input", ad.INVALID: "invalid_input"}
_STATUS_ORDER = [ad.INCOMPLETE, ad.UNSUPPORTED, ad.LOOKALIKE, ad.WEBSITE, ad.AMBIGUOUS, ad.INVALID]
_CAREER_LABELS = {"careers", "career", "jobs", "join", "work", "apply", "talent"}
_CAREER_PATHS = {"careers", "career", "jobs", "join-us", "joinus", "work-with-us", "opportunities", "vacancies", "karriere",
                 "carreiras", "empleo", "openings"}


class PipelineError(ValueError):
    pass


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def board_id(provider: str, ids: dict[str, str]) -> str:
    if provider == "workday":
        return f"workday:{ids['tenant']}/{ids['wd_cluster']}/{ids['site']}"
    return f"{provider}:{ids['token']}"


def request_host(provider: str, ids: dict[str, str]) -> str:
    if provider == "workday":
        return f"{ids['tenant']}.{ids['wd_cluster']}.myworkdayjobs.com"  # fetch_workday_cxs host
    return urlsplit(bv.CONNECTORS[provider]["url"]).hostname or ""


def _candidate(det: dict, field: str, raw: str, n: int) -> dict:
    bid = board_id(det["ats"], det["identifiers"])
    return {"provider": det["ats"], "identifiers": det["identifiers"], "board_id": bid, "board_key": bid.casefold(),
            "from_field": field, "from_row": n, "original_url": raw, "normalized_url": det["normalized_url"]}


def _pattern(det: dict) -> str:
    """URL shape for the custom-page report; a hint for the next adapter lane, never a board."""
    if det["status"] == ad.UNSUPPORTED:
        return f"ats:{det['ats']}"
    if det["status"] == ad.LOOKALIKE:
        return "lookalike_ats_host"
    parts = urlsplit(det["normalized_url"] or "")
    labels = (parts.hostname or "").split(".")
    prefix = f"{labels[0]}.<domain>" if len(labels) > 2 and labels[0] in _CAREER_LABELS else "<domain>"
    segs = [s for s in parts.path.split("/") if s]
    path = "/" if not segs else (f"/{segs[0].lower()}" if segs[0].lower() in _CAREER_PATHS else "/<other>")
    return prefix + path


def _check_row(r: Any) -> dict:
    if not isinstance(r, dict):
        raise PipelineError(f"row {r!r} is not an object")
    n = r.get("source_row")
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        raise PipelineError(f"source_row {n!r} is not a positive integer")
    if not isinstance(r.get("source_version"), str) or not r["source_version"].strip():
        raise PipelineError(f"row {n}: source_version is required")
    return r


def detect(rows: list[dict]) -> tuple[list[dict], list[dict]]:
    """(companies, duplicates). Rows are processed in source_row order; a later row sharing a website domain or a
    board with an earlier one is a duplicate of it (its board candidates are kept on the earlier row)."""
    rows = sorted((_check_row(r) for r in rows), key=lambda r: r["source_row"])
    seen_rows = [r["source_row"] for r in rows]
    if len(set(seen_rows)) != len(seen_rows):
        raise PipelineError("duplicate source_row values in input")
    companies: list[dict] = []
    duplicates: list[dict] = []
    owner: dict[str, dict] = {}
    for r in rows:
        n = r["source_row"]
        name = r.get("company_name") if isinstance(r.get("company_name"), str) else ""
        dets = []
        for field in ("website_url", "known_ats_url"):
            raw = r.get(field) if isinstance(r.get(field), str) else ""
            if raw.strip():
                dets.append((field, raw, ad.detect_ats(raw)))
        cands = [_candidate(d, f, raw, n) for f, raw, d in dets if d["status"] == ad.CANDIDATE]
        web = next((d for f, _, d in dets if f == "website_url"), None)
        keys = ([f"domain:{web['normalized_domain']}"] if web and web["status"] != ad.CANDIDATE and web["normalized_domain"] else [])
        keys += [f"board:{c['board_key']}" for c in cands]
        hit = next((k for k in keys if k in owner), None)
        if hit:
            kept = owner[hit]
            duplicates.append({"source_row": n, "duplicate_of_row": kept["source_row"], "key": hit})
            kept["merged_rows"].append(n)
            have = {x["board_key"] for x in kept["candidates"]}
            kept["candidates"].extend(c for c in cands if c["board_key"] not in have)
            for k in keys:
                owner.setdefault(k, kept)
            continue
        other = [d for _, _, d in dets if d["status"] != ad.CANDIDATE]
        best = min(other, key=lambda d: _STATUS_ORDER.index(d["status"]) if d["status"] in _STATUS_ORDER else 99, default=None)
        c = {"source_row": n, "source_version": r["source_version"], "company_name": name,
             "website_url": r.get("website_url") or "", "known_ats_url": r.get("known_ats_url") or "",
             "normalized_website": web["normalized_url"] if web else None, "normalized_domain": web["normalized_domain"] if web else None,
             "candidates": cands, "merged_rows": [], "bucket": None, "reason": None,
             "url_pattern": _pattern(best) if best and _NO_CANDIDATE_BUCKET.get(best["status"]) in ("custom_or_unknown", "unsupported_ats") else None,
             "_best": best, "_shape": r.get("_shape")}
        companies.append(c)
        for k in keys:
            owner[k] = c
    for c in companies:
        _bucket(c)
    return companies, duplicates


def _bucket(c: dict) -> None:
    best, shape = c.pop("_best"), c.pop("_shape")
    boards = sorted({x["board_key"] for x in c["candidates"]})
    if shape or not c["company_name"].strip():
        c["bucket"], c["reason"] = "invalid_input", shape or "company name blank"
    elif len(boards) > 1:
        c["bucket"], c["reason"] = "conflicting", f"different supported boards: {boards}"
    elif boards:
        c["bucket"], c["reason"] = "supported_candidate", "explicit supported ATS URL; not verified"
    elif best is None:
        c["bucket"], c["reason"] = "invalid_input", "no url"
    else:
        c["bucket"], c["reason"] = _NO_CANDIDATE_BUCKET.get(best["status"], "invalid_input"), best["reason"]
    if c["bucket"] not in ("custom_or_unknown", "unsupported_ats"):
        c["url_pattern"] = None


def plan_verification(companies: list[dict], batch_size: int = DEFAULT_BATCH_SIZE) -> dict:
    if batch_size < 1:
        raise PipelineError("batch_size must be positive")
    entries = []
    for c in companies:
        if c["bucket"] != "supported_candidate":
            continue
        x = c["candidates"][0]
        host = request_host(x["provider"], x["identifiers"])
        entries.append({"board_id": x["board_id"], "board_key": x["board_key"], "provider": x["provider"], "source_row": c["source_row"],
                        "request_host": host, "politeness_key": host,
                        "min_interval_seconds": POLITENESS["min_interval_seconds"].get(x["provider"], POLITENESS["min_interval_seconds"]["default"])})
    entries.sort(key=lambda e: (e["provider"], e["board_key"]))
    batches = []
    for i in range(0, len(entries), batch_size):
        chunk = entries[i:i + batch_size]
        batches.append({"batch_id": f"vb-{i // batch_size + 1:04d}-{_sha([e['board_key'] for e in chunk])[:10]}", "entries": chunk})
    return {"contract_version": CONTRACT_VERSION, "kind": "verified_board_verification_plan", "requests_made": 0,
            "note": "Plan only. No request was made. A runner must honor politeness and retry_policy.",
            "politeness": POLITENESS, "retry_policy": RETRY_POLICY, "batch_size": batch_size, "batches": batches,
            "excluded_conflicting_rows": [c["source_row"] for c in companies if c["bucket"] == "conflicting"]}


def _evidence_key(e: dict) -> str | None:
    p = e.get("provider")
    if p not in SUPPORTED:
        return None
    ids = e.get("identifiers") if p == "workday" else ({"token": e.get("token")} if e.get("token") else None)
    try:
        return board_id(p, ids).casefold() if isinstance(ids, dict) else None
    except (KeyError, TypeError):
        return None


def _evaluate(e: dict, cand: dict) -> dict:
    """Outcome of one evidence record against the company's one candidate board."""
    reasons = []
    p = e.get("provider")
    if not p:
        reasons.append("missing_provider")
    elif p != cand["provider"]:
        reasons.append("provider_mismatch")
    ids = e.get("identifiers") if cand["provider"] == "workday" else ({"token": e["token"]} if e.get("token") else None)
    if not ids:
        reasons.append("missing_token")
    elif {k: str(v).casefold() for k, v in ids.items()} != {k: v.casefold() for k, v in cand["identifiers"].items()}:
        reasons.append("token_mismatch")
    url = e.get("board_url")
    if not url:
        reasons.append("missing_board_url")
    else:
        d = ad.detect_ats(url)
        if d["status"] != ad.CANDIDATE or board_id(d["ats"], d["identifiers"]).casefold() != cand["board_key"]:
            reasons.append("board_url_mismatch")
    kind = e.get("evidence_kind")
    if kind not in EVIDENCE_KINDS:
        reasons.append("missing_evidence_kind" if kind is None else "invalid_evidence_kind")
    status = e.get("http_status")
    retry = {"retry": False, "cooldown_seconds": None}
    count = e.get("sample_job_count")
    if not isinstance(status, int) or isinstance(status, bool):
        reasons.append("missing_http_status")
    elif status != 200:
        if status == 404:
            reasons.append("http_404_not_found")
        elif status == 429:
            reasons.append("http_429_rate_limited_retry_later")
            retry = {"retry": True, "cooldown_seconds": RETRY_POLICY["cooldown_seconds_after_429"]}
        elif status >= 500:
            reasons.append(f"http_{status}_server_error_retry_later")
            retry = {"retry": True, "cooldown_seconds": RETRY_POLICY["base_delay_seconds"]}
        else:
            reasons.append(f"http_{status}")
        count = None  # a non-200 answer carries no job-count evidence
    else:
        body = e.get("cached_body")
        if isinstance(body, str) and cand["provider"] in bv.CONNECTORS:
            got = bv.classify(cand["provider"], 200, body.encode()).get("usable_postings")
            if isinstance(count, int) and got is not None and count != got:
                reasons.append("sample_count_mismatch")
            count = got if got is not None else count
        if not isinstance(count, int) or isinstance(count, bool):
            reasons.append("missing_sample_job_count")
            count = None
        elif count < 1:
            reasons.append("zero_sample_jobs")
    return {"status": "unverified" if reasons else "verified", "reason": "; ".join(reasons) or None, "sample_job_count": count,
            "http_status": status if isinstance(status, int) else None, "retry": retry, "board_url": url or None, "evidence_kind": kind}


def _record(c: dict, evidence: list[dict], checked_at: str) -> dict:
    evidence = sorted(evidence, key=_sha)
    head = {"contract_version": CONTRACT_VERSION, "company_name": c["company_name"], "source_row": c["source_row"],
            "source_version": c["source_version"], "original_website_url": c["website_url"], "checked_at": checked_at}
    ehash = _sha({"source_row": c["source_row"], "source_version": c["source_version"], "checked_at": checked_at, "evidence": evidence})
    if c["bucket"] == "conflicting":
        return {**head, "provider": None, "token": None, "identifiers": None, "board_id": None, "board_url": None, "sample_job_count": None,
                "http_status": None, "evidence_kind": None, "evidence_hash": ehash, "status": "conflicting", "reason": c["reason"],
                "retry": {"retry": False, "cooldown_seconds": None}, "candidates": c["candidates"], "evidence": evidence}
    cand = c["candidates"][0]
    outs = [_evaluate(e, cand) for e in evidence]
    if not outs:
        out = {"status": "unverified", "reason": "no_evidence_supplied", "sample_job_count": None, "http_status": None,
               "retry": {"retry": False, "cooldown_seconds": None}, "board_url": None, "evidence_kind": None}
    elif len({_sha([o["status"], o["reason"], o["sample_job_count"], o["http_status"]]) for o in outs}) > 1:
        out = {**outs[0], "status": "conflicting", "reason": "evidence_records_disagree"}
    else:
        out = outs[0]
    ids = cand["identifiers"]
    token = ids.get("token") or f"{ids['tenant']}/{ids['wd_cluster']}/{ids['site']}"
    return {**head, "provider": cand["provider"], "token": token, "identifiers": ids, "board_id": cand["board_id"], **out,
            "evidence_hash": ehash, "candidates": [cand], "evidence": evidence}


def verify(companies: list[dict], evidence: list[Any], checked_at: str, checkpoint: dict | None = None, limit: int | None = None) -> dict:
    """Checks supplied evidence for companies[next_index:next_index+limit]. Resumable: the checkpoint names the next
    unprocessed company and every board already verified, which is never verified or proposed twice."""
    if not isinstance(checked_at, str) or not checked_at.strip():
        raise PipelineError("checked_at must be supplied by the caller")
    fingerprint = _sha([[c["source_row"], c["bucket"], [x["board_key"] for x in c["candidates"]]] for c in companies])
    start, done_keys, done_records = 0, [], []
    if checkpoint:
        if checkpoint.get("contract_version") != CONTRACT_VERSION or checkpoint.get("input_fingerprint") != fingerprint:
            raise PipelineError("checkpoint belongs to a different input or contract version")
        start, done_keys, done_records = checkpoint["next_index"], list(checkpoint["verified_board_keys"]), list(checkpoint["verified_records"])
    end = len(companies) if limit is None else min(len(companies), start + max(limit, 0))

    row_owner = {n: c for c in companies for n in [c["source_row"], *c["merged_rows"]]}
    board_owner = {x["board_key"]: c for c in companies for x in c["candidates"]}
    bound: dict[int, list[dict]] = {}
    unmatched = []
    for e in evidence:
        if not isinstance(e, dict):
            unmatched.append({"evidence": e, "reason": "not_an_object"})
            continue
        n = e.get("source_row")
        c = row_owner.get(n) if n is not None else board_owner.get(_evidence_key(e) or "")
        if c is None:
            unmatched.append({"evidence": e, "reason": "unknown_source_row" if n is not None else "not_bound_to_a_candidate"})
        elif c["bucket"] not in ("supported_candidate", "conflicting"):
            unmatched.append({"evidence": e, "reason": "no_supported_candidate_for_row"})
        else:
            bound.setdefault(c["source_row"], []).append(e)

    records = []
    for c in companies[start:end]:
        if c["bucket"] not in ("supported_candidate", "conflicting"):
            continue
        if c["bucket"] == "supported_candidate" and c["candidates"][0]["board_key"] in done_keys:
            continue  # verified in an earlier run
        r = _record(c, bound.get(c["source_row"], []), checked_at)
        records.append(r)
        if r["status"] == "verified":
            done_keys.append(c["candidates"][0]["board_key"])
            done_records.append(r)
    checkpoint_out = {"contract_version": CONTRACT_VERSION, "input_fingerprint": fingerprint, "next_index": end, "total": len(companies),
                      "verified_board_keys": sorted(done_keys), "verified_records": done_records}
    return {"records": records, "unmatched_evidence": unmatched, "checkpoint": checkpoint_out}


def build_waves(verified: list[dict]) -> list[dict]:
    ordered = sorted(verified, key=lambda r: (r["source_row"], r["board_id"].casefold()))
    waves, i = [], 0
    while i < len(ordered):
        cap = FIRST_WAVE_CAP if not waves else LATER_WAVE_CAP
        chunk = ordered[i:i + cap]
        waves.append({"contract_version": CONTRACT_VERSION, "kind": "verified_board_proposal_wave", "wave": len(waves) + 1, "cap": cap,
                      "count": len(chunk), "note": "Proposal only: not in the registry, not enabled, not live. Review before any registry change.",
                      "records": chunk})
        i += cap
    return waves


def custom_report(companies: list[dict]) -> list[dict]:
    groups: dict[str, list[int]] = {}
    for c in companies:
        if c["url_pattern"]:
            groups.setdefault(c["url_pattern"], []).append(c["source_row"])
    return [{"pattern": p, "count": len(rows), "source_rows": sorted(rows)[:20]}
            for p, rows in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0]))]


def run_pipeline(rows: list[dict], evidence: list[Any], checked_at: str, checkpoint: dict | None = None,
                 limit: int | None = None, batch_size: int = DEFAULT_BATCH_SIZE) -> dict:
    companies, duplicates = detect(rows)
    verification = verify(companies, evidence, checked_at, checkpoint, limit)
    buckets: dict[str, int] = {}
    for c in companies:
        buckets[c["bucket"]] = buckets.get(c["bucket"], 0) + 1
    return {"contract_version": CONTRACT_VERSION, "checked_at": checked_at, "counts": {"rows": len(rows), "companies": len(companies),
            "duplicates": len(duplicates), "buckets": dict(sorted(buckets.items()))}, "companies": companies, "duplicates": duplicates,
            "plan": plan_verification(companies, batch_size), "verification": verification,
            "waves": build_waves(verification["checkpoint"]["verified_records"]), "custom_report": custom_report(companies)}


def rows_from_csv(path: Path, company_col: str, website_col: str | None, known_col: str | None, source_version: str) -> list[dict]:
    _, raw = csi.read_rows(path, {"company": company_col, "website": website_col, "careers": known_col})
    out = []
    for n, _lines, rec in raw:
        r = {"source_row": n, "source_version": source_version, "company_name": rec.get("company", ""),
             "website_url": rec.get("website", ""), "known_ats_url": rec.get("careers", "")}
        if rec.get("_shape"):
            r["_shape"] = rec["_shape"]
        out.append(r)
    return out


def write_outputs(result: dict, out_dir: Path) -> list[Path]:
    """Writes the report files into out_dir only. Refuses the repo's data/ and .github/ trees (registry, workflows)."""
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise PipelineError(f"refusing to write into {bad}: proposals never go to the registry or workflows")
    target.mkdir(parents=True, exist_ok=True)
    files = {"pipeline_report.json": {k: v for k, v in result.items() if k not in ("plan", "waves", "custom_report")},
             "verification_plan.json": result["plan"], "checkpoint.json": result["verification"]["checkpoint"],
             "custom_pattern_report.json": {"contract_version": CONTRACT_VERSION, "groups": result["custom_report"]}}
    for w in result["waves"]:
        files[f"wave_{w['wave']:03d}.json"] = w
    paths = []
    for name, data in files.items():
        p = target / name
        p.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        paths.append(p)
    return paths


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--csv", required=True, type=Path)
    a.add_argument("--company-col", required=True)
    a.add_argument("--website-col")
    a.add_argument("--known-ats-col")
    a.add_argument("--source-version", required=True)
    a.add_argument("--evidence", type=Path, help="local JSON list of fixture / cached-response evidence records")
    a.add_argument("--checked-at", required=True)
    a.add_argument("--checkpoint", type=Path)
    a.add_argument("--limit", type=int)
    a.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        rows = rows_from_csv(args.csv, args.company_col, args.website_col, args.known_ats_col, args.source_version)
        evidence = json.loads(args.evidence.read_text(encoding="utf-8")) if args.evidence else []
        if not isinstance(evidence, list):
            raise PipelineError("evidence file must be a JSON list")
        checkpoint = json.loads(args.checkpoint.read_text(encoding="utf-8")) if args.checkpoint else None
        result = run_pipeline(rows, evidence, args.checked_at, checkpoint, args.limit, args.batch_size)
        write_outputs(result, args.out_dir)
    except (PipelineError, csi.MappingError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result["counts"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
