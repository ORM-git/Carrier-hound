"""Row 78 Python wiring: per-source fetch evidence for the Python ingestion pipeline.

Mirrors src/lib/ingestion/fetchEvidence.ts (fetch-evidence-v1) exactly - both pipelines write
the same shape through the same record_job_fetch_evidence rpc. Same honesty limits as the TS
wiring: one aggregate page attempt per source run, reportedTotal always None,
single_response_source defaults False, so verdicts here are always "incomplete" and SHIELD
boards from guarded expiry. An unchanged (304) board is recorded as an ok run with an unknown
count (empty_without_reported_total): a later slice can mark it complete only by carrying the
previous fetch's job keys per the row 81 contract. Unknown is never reported as complete.
"""
from __future__ import annotations

from typing import Any

from .persistence import db_error_diagnostic

FETCH_EVIDENCE_VERSION = "fetch-evidence-v1"
PY_INGEST_MAPPING_VERSION = "py-ingest-map-v1"

_COMPLETE_REASONS = {"all_pages_ok_total_matches", "single_response_source"}


def evaluate_board_completeness(
    *,
    pages: list[dict[str, Any]],
    reported_total: int | None,
    mapped_jobs: int,
    capped: bool = False,
    single_response_source: bool = False,
) -> dict[str, Any]:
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


def _iso(label: str, value: str) -> "Any":
    from datetime import datetime

    if not value:
        raise ValueError(f"{label} must be an ISO timestamp")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{label} must be an ISO timestamp") from None


def build_fetch_evidence(
    *,
    source: str,
    board: str,
    started_at: str,
    finished_at: str,
    pages: list[dict[str, Any]],
    reported_total: int | None,
    mapped_jobs: int,
    capped: bool = False,
    single_response_source: bool = False,
) -> dict[str, Any]:
    if not PY_INGEST_MAPPING_VERSION.strip():
        raise ValueError("schemaMappingVersion is required")
    if _iso("finishedAt", finished_at) < _iso("startedAt", started_at):
        raise ValueError("finishedAt is before startedAt")
    pages = sorted(pages, key=lambda p: p["index"])
    return {
        "version": FETCH_EVIDENCE_VERSION,
        "source": source,
        "board": board,
        "pipeline": "python",
        "schemaMappingVersion": PY_INGEST_MAPPING_VERSION,
        "startedAt": started_at,
        "finishedAt": finished_at,
        "pages": pages,
        "reportedTotal": reported_total,
        "mappedJobs": mapped_jobs,
        "completeness": evaluate_board_completeness(
            pages=pages,
            reported_total=reported_total,
            mapped_jobs=mapped_jobs,
            capped=capped,
            single_response_source=single_response_source,
        ),
    }


def build_source_run_evidence(
    *,
    source: str,
    board: str,
    started_at: str,
    finished_at: str,
    fetched: int,
    mapped: int,
    ok: bool,
    single_response_source: bool = False,
) -> dict[str, Any]:
    """One source run at the run_isolated_source layer: a single aggregate page attempt."""
    if ok:
        pages = [{"index": 0, "status": "ok", "httpStatus": None, "jobsReturned": fetched}]
        mapped_jobs = mapped
    else:
        pages = [{"index": 0, "status": "error", "httpStatus": None, "jobsReturned": 0}]
        mapped_jobs = 0
    return build_fetch_evidence(
        source=source,
        board=board,
        started_at=started_at,
        finished_at=finished_at,
        pages=pages,
        reported_total=None,
        mapped_jobs=mapped_jobs,
        single_response_source=single_response_source,
    )


async def persist_fetch_evidence(client: Any, credentials: tuple[str, str], evidence: dict[str, Any]) -> tuple[bool, str | None]:
    """POST the evidence to the record_job_fetch_evidence rpc. Never raises: (ok, redacted_error)."""
    supabase_url, service_key = credentials
    endpoint = supabase_url.rstrip("/") + "/rest/v1/rpc/record_job_fetch_evidence"
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }
    try:
        resp = await client.post(endpoint, json={"p": evidence}, headers=headers)
    except Exception as exc:  # transport failure: the run itself already succeeded/failed honestly
        return False, f"{type(exc).__name__}: transport error"
    if resp.status_code >= 300:
        code, reason = db_error_diagnostic(resp.status_code, resp.text)
        return False, f"HTTP {resp.status_code} ({code or 'no sqlstate'}): {reason}"
    return True, None
