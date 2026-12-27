"""Row 78 (Python half, live): emit one fetch-evidence-v1 payload per source run and persist it
through the record_job_fetch_evidence RPC (owner SQL 20261201d_job_fetch_evidence.sql).

Same honesty limits as the TS wiring layer (src/lib/ingestion/sourceRunEvidence.ts): the fetcher
call is a black box at this integration point, so the run is modeled as ONE aggregate page attempt
with unknown httpStatus and reportedTotal null. Completeness can only come from a declared
single-response provider (ashby/lever: whole board in one JSON response); anything else stays
incomplete, which under guarded-expiry-v1 SHIELDS the board's jobs from expiry. Unknown is never
reported as complete. Partial-coverage sources (is_full_coverage False) are modeled as capped and
are never complete.

Best-effort like the TS half: nothing here raises into ingestion, and a missing RPC disables
emission for the rest of the run.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

import httpx

FETCH_EVIDENCE_VERSION = "fetch-evidence-v1"
# Same value as scripts/scraper/offline_fetch_evidence.py's PY_INGEST_MAPPING_VERSION ("#962's
# constant"): one mapping version for the whole Python pipeline. Bump it whenever fetchers.py's
# extraction changes so rows stay attributable.
PY_INGEST_MAPPING_VERSION = "py-ingest-map-v1"
# Providers whose board API returns every job in a single response (declared with evidence; same
# declarations as offline_fetch_evidence.PROVIDERS).
SINGLE_RESPONSE_PROVIDERS = frozenset({"ashby", "lever"})

_MISSING = re.compile(r"does not exist|PGRST202|42883|function not found", re.IGNORECASE)
_disabled = False


def _evaluate_board_completeness(pages: list[dict[str, Any]], reported_total: int | None, mapped_jobs: int,
                                 capped: bool = False, single_response_source: bool = False) -> dict[str, Any]:
    """Line-for-line port of evaluateBoardCompleteness in src/lib/ingestion/fetchEvidence.ts
    (kept in sync with scripts/scraper/offline_fetch_evidence.py's port)."""
    pages = sorted(pages, key=lambda p: p["index"])
    if not pages:
        return {"complete": False, "reason": "no_pages"}
    for p in pages:
        if p["status"] != "ok":
            return {"complete": False, "reason": f"page_{p['status']}"}
    if any(p["index"] != i for i, p in enumerate(pages)):
        return {"complete": False, "reason": "page_gap"}
    if capped:
        return {"complete": False, "reason": "capped"}
    returned = sum(p["jobsReturned"] for p in pages)
    if reported_total is None:
        if returned == 0:
            return {"complete": False, "reason": "empty_without_reported_total"}
        if single_response_source and len(pages) == 1 and mapped_jobs == returned:
            return {"complete": True, "reason": "single_response_source"}
        return {"complete": False, "reason": "total_unknown"}
    if returned != reported_total or mapped_jobs != reported_total:
        return {"complete": False, "reason": "total_mismatch"}
    return {"complete": True, "reason": "all_pages_ok_total_matches"}


def page_from_report(rep: dict[str, Any]) -> dict[str, Any]:
    """The one aggregate page this integration point can see, carrying whatever the fetcher measured.

    The fetcher is still a black box for jobs and totals, but it is no longer blind on transport: a
    workday board that was refused records `trigger_status` and `error_class` in `rep["measures"]`,
    and those measures are attached by the time evidence is written (evidence follows persistence at
    the end of the run, engine.record_fetch_evidence). Reporting a 429 as a plain `error` made every
    rate-limited board indistinguishable from a broken page in the one artifact that outlives the run:
    measured 25 Dec, 8 of 12 workday boards were refused with HTTP 429 and every evidence row said
    `page_error` with `httpStatus` null, which took three lanes and a CI artifact to explain.

    Only a measured 429 is called `rate_limited`. Anything else stays `error`, so this cannot invent a
    cause the fetcher did not observe.
    """
    ok = bool(rep.get("completed")) and rep.get("status") == "ok"
    fetched = int(rep.get("fetched") or 0)
    measures = rep.get("measures") or {}
    code = measures.get("trigger_status")
    http_status = code if isinstance(code, int) and not isinstance(code, bool) else None
    if ok:
        # A board that recovered still carries the 429 it saw, and a reader of that row would read it as a
        # failure. The status is only evidence of a failure when the read failed, so an ok page carries none.
        return {"index": 0, "status": "ok", "httpStatus": None, "jobsReturned": fetched}
    if http_status == 429:
        status = "rate_limited"
    else:
        status = "error"
    return {"index": 0, "status": status, "httpStatus": http_status, "jobsReturned": 0}


def board_completeness(rep: dict[str, Any]) -> dict[str, Any]:
    """The completeness verdict for one board report, from exactly the inputs the evidence payload uses.

    One definition, so the verdict the expiry guard reads and the verdict the evidence row records cannot drift
    apart (22 Dec).
    """
    ok = bool(rep.get("completed")) and rep.get("status") == "ok"
    fetched = int(rep.get("fetched") or 0)
    # mapped = what the fetcher itself returned (ingest-level validation is not a fetch gap), same
    # convention as the TS wiring at scripts/ingest.ts recordSourceEvidence.
    pages = [page_from_report(rep)]
    # A partial-coverage source (jobspy, aggregators, workday measures) is capped by design: it must
    # never produce a complete verdict.
    capped = not bool(rep.get("is_full_coverage", True))
    single_response = rep.get("source_type") in SINGLE_RESPONSE_PROVIDERS
    return _evaluate_board_completeness(pages, None, fetched if ok else 0, capped=capped,
                                        single_response_source=single_response)


def build_evidence_from_report(rep: dict[str, Any], started_at: datetime, finished_at: datetime) -> dict[str, Any]:
    """One fetch-evidence-v1 payload (the exact camelCase RPC body) from a run_isolated_source report."""
    ok = bool(rep.get("completed")) and rep.get("status") == "ok"
    fetched = int(rep.get("fetched") or 0)
    pages = [page_from_report(rep)]
    return {
        "version": FETCH_EVIDENCE_VERSION,
        "source": rep.get("source_type") or "",
        "board": rep.get("source") or "",
        "pipeline": "python",
        "schemaMappingVersion": PY_INGEST_MAPPING_VERSION,
        "startedAt": started_at.isoformat(),
        "finishedAt": finished_at.isoformat(),
        "pages": pages,
        "reportedTotal": None,
        "mappedJobs": fetched if ok else 0,
        "completeness": board_completeness(rep),
    }


async def emit_fetch_evidence(client: httpx.AsyncClient, supabase_url: str, service_key: str,
                              rep: dict[str, Any], started_at: datetime, finished_at: datetime) -> None:
    """Persist one report's evidence. Never raises; a missing RPC disables the rest of the run."""
    global _disabled
    if _disabled:
        return
    try:
        evidence = build_evidence_from_report(rep, started_at, finished_at)
    except Exception as exc:  # evidence build failure is non-fatal
        print(f"   [Fetch Evidence] build failed (non-fatal): {exc}")
        return
    headers = {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
    try:
        resp = await client.post(
            f"{supabase_url.rstrip('/')}/rest/v1/rpc/record_job_fetch_evidence",
            headers=headers, json={"p": evidence}, timeout=10.0)
        if resp.status_code >= 400:
            text = resp.text or ""
            if _MISSING.search(text):
                _disabled = True
                print("   [Fetch Evidence] record_job_fetch_evidence missing on this database; "
                      "evidence persistence disabled for the rest of this run")
            else:
                print(f"   [Fetch Evidence] persist failed (non-fatal): HTTP {resp.status_code}")
    except Exception as exc:  # never break ingestion
        print(f"   [Fetch Evidence] persist failed (non-fatal): {type(exc).__name__}")
