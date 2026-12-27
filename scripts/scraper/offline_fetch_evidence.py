"""Row 78 (Python half), OFFLINE ONLY: fetch-evidence, seen-event and seen-set-summary emission from supplied
fixture pages, serialized as JSONL under a caller-chosen --out-dir. Dry run is the only mode: there is no apply
path, no network, no database client. Nothing here is imported by run_ingestion.py.

Row shapes follow the row35/78/80 stack (fetchEvidence.ts, 20261201d/f/h). Payloads are the exact camelCase RPC
payloads; anything the DB generates (fetch uuid, job uuid) or computes (seen_events_persisted, seen_set_complete)
is null in the payload and carried in a separate `provisional` block. An emitted file is never live persistence,
expiry input or owner approval.

  python -m scripts.scraper.offline_fetch_evidence --fixture f1.json --fixture f2.json \
      --started-at 2026-12-01T00:00:00Z --finished-at 2026-12-01T00:01:00Z --out-dir out/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

CONTRACT_VERSION = "python-fetch-evidence-offline-v1"
FETCH_EVIDENCE_VERSION = "fetch-evidence-v1"
LIFECYCLE_EVENTS_VERSION = "lifecycle-events-v1"
SEEN_SET_SUMMARY_VERSION = "seen-set-summary-v1"
# Same value as #962's constant; bump it whenever fetchers.py's extraction changes so rows stay attributable.
PY_INGEST_MAPPING_VERSION = "py-ingest-map-v1"
PROVIDER_PROVEN_REASON = "all_pages_ok_total_matches"  # the only reason the row 80 consumer accepts

# Per provider: where the job list lives, the fields fetchers.py requires before it maps a job (a row it would
# skip is not "mapped"), where the provider reports a total, and whether it is a declared single-response API.
PROVIDERS: dict[str, dict[str, Any]] = {
    "greenhouse": {"list": "jobs", "id": "id", "required": ("id", "title", "absolute_url"), "total": ("meta", "total"), "key": "{token}-{id}"},
    "smartrecruiters": {"list": "content", "id": "id", "required": ("id", "name"), "total": ("totalFound",), "key": "{token}:{id}"},
    "ashby": {"list": "jobs", "id": "id", "required": ("id", "title", "jobUrl"), "single_response": True, "key": "{token}:{id}"},
    "lever": {"list": None, "id": "id", "required": ("id", "text", "hostedUrl"), "single_response": True, "key": "{token}:{id}"},
    # shortcut: no Python fetcher and no sampled response exists for these two, so evidence stays unknown
    # (no total, not single-response); upgrade once owner-supplied samples prove a total field.
    "workable": {"list": "jobs", "id": "shortcode", "required": ("shortcode",), "unsampled": True, "key": "{token}:{id}"},
    "recruitee": {"list": "offers", "id": "id", "required": ("id",), "unsampled": True, "key": "{token}:{id}"},
}


def evaluate_board_completeness(pages: list[dict[str, Any]], reported_total: int | None, mapped_jobs: int,
                                capped: bool = False, single_response_source: bool = False) -> dict[str, Any]:
    """Line-for-line port of evaluateBoardCompleteness in src/lib/ingestion/fetchEvidence.ts."""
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
    return {"complete": True, "reason": PROVIDER_PROVEN_REASON}


def _page_status(page: dict[str, Any]) -> str:
    if page.get("status"):
        return page["status"]
    code = page.get("httpStatus")
    if isinstance(code, int) and 200 <= code < 300:
        return "ok"
    return "rate_limited" if code == 429 else "error"


def _iso(label: str, value: str) -> datetime:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        raise ValueError(f"{label} must be an ISO timestamp") from None


def build_records(fixture: dict[str, Any], started_at: str, finished_at: str) -> dict[str, Any]:
    """One adapter run over supplied fixture pages -> the three record families. Pure; no I/O."""
    if _iso("finishedAt", finished_at) < _iso("startedAt", started_at):
        raise ValueError("finishedAt is before startedAt")
    provider = fixture.get("provider")
    spec = PROVIDERS.get(provider)  # type: ignore[arg-type]
    if spec is None:
        raise ValueError(f"unsupported provider: {provider}")
    board = fixture["board"]
    token = board["token"]
    if not token:
        raise ValueError("board.token is required")

    pages, keys, mapped, reported_total, details = [], [], 0, None, []
    for raw in sorted(fixture["pages"], key=lambda p: p["index"]):
        status = _page_status(raw)
        items = []
        if status == "ok":
            body = raw.get("body")
            items = body if spec["list"] is None else (body or {}).get(spec["list"])
            if not isinstance(items, list):  # malformed body is never a success-empty page
                status, items = "error", []
                details.append(f"page {raw['index']} malformed body")
        else:
            details.append(f"page {raw['index']} {status} (HTTP {raw.get('httpStatus')})")
        if status == "ok" and "total" in spec and reported_total is None and raw["index"] == 0:
            node: Any = raw.get("body")
            for part in spec["total"]:
                node = node.get(part) if isinstance(node, dict) else None
            if isinstance(node, int) and not isinstance(node, bool) and node >= 0:
                reported_total = node
        for item in items:
            if isinstance(item, dict) and all(item.get(f) for f in spec["required"]):
                mapped += 1
                keys.append(spec["key"].format(token=token, id=item[spec["id"]]))
        pages.append({"index": raw["index"], "status": status, "httpStatus": raw.get("httpStatus"), "jobsReturned": len(items)})

    completeness = evaluate_board_completeness(pages, reported_total, mapped, bool(fixture.get("capped")),
                                               bool(spec.get("single_response")))
    # Fail closed on a planned page that never arrived (the TS evaluator only sees pages it was handed).
    present = {p["index"] for p in pages}
    missing = [i for i in range(fixture.get("expectedPageCount") or 0) if i not in present]
    if missing:
        details.append("missing page(s) " + ",".join(map(str, missing)))
        if not completeness["reason"].startswith("page_"):  # a missing page is the root cause, not the count
            completeness = {"complete": False, "reason": "page_gap"}
    if completeness["reason"] == "total_mismatch":
        details.append(f"seen {mapped} mapped / {sum(p['jobsReturned'] for p in pages)} returned vs provider total {reported_total}")

    evidence_payload = {
        "version": FETCH_EVIDENCE_VERSION, "source": provider, "board": token, "pipeline": "python",
        "schemaMappingVersion": PY_INGEST_MAPPING_VERSION, "startedAt": started_at, "finishedAt": finished_at,
        "pages": pages, "reportedTotal": reported_total, "mappedJobs": mapped, "completeness": completeness,
    }
    fetch_ref = "pyfe:" + hashlib.sha256(json.dumps(evidence_payload, sort_keys=True).encode()).hexdigest()[:16]
    evidence_class = ("provider_proven_total" if "total" in spec else "single_response_source"
                      if spec.get("single_response") else "unknown_unsampled")

    unique_keys = sorted(set(keys))
    # record_job_seen_batch raises unless the evidence row is complete: no seen rows otherwise.
    seen_keys = unique_keys if completeness["complete"] else []
    seen = [{"payload": {"version": LIFECYCLE_EVENTS_VERSION, "jobId": None, "kind": "seen", "at": finished_at,
                         "evidenceFetchIds": [], "fetchId": None, "actor": None, "note": None},
             "provisional": {"fetchRef": fetch_ref, "source": provider, "jobKey": k}} for k in seen_keys]

    persisted = len(seen)
    db_formula = completeness["complete"] and persisted == mapped  # 20261201h, projecting zero rejects/unattributed
    summary_payload = {"fetchId": None, "requested": len(unique_keys), "unattributed": 0, "skippedCap": 0,
                       "skippedNoEvidence": 0 if completeness["complete"] else len(unique_keys),
                       "inserted": persisted, "duplicate": 0, "rejected": 0, "failed": 0}
    return {
        "evidence": {"payload": evidence_payload, "provisional": {
            "fetchRef": fetch_ref, "contractVersion": CONTRACT_VERSION, "evidenceClass": evidence_class,
            "boardUrl": board.get("boardUrl"), "sourceRow": board.get("sourceRow"), "reasonDetail": details}},
        "seen": seen,
        "summary": {"payload": summary_payload, "provisional": {
            "fetchRef": fetch_ref, "version": SEEN_SET_SUMMARY_VERSION,
            "projection": "assumes every jobKey resolves to exactly one jobs.id and no DB rejects",
            "inputDuplicates": len(keys) - len(unique_keys),
            "seenEventsPersisted": persisted,
            # Row 80 only trusts provider-proven totals; single_response_source never qualifies.
            "seenSetComplete": db_formula and completeness["reason"] == PROVIDER_PROVEN_REASON,
            "dbFormulaWouldSay": db_formula,
            "completenessReasonCopy": completeness["reason"]}},
    }


def _jsonl(rows: list[dict[str, Any]]) -> str:
    return "".join(json.dumps(r, sort_keys=True, separators=(",", ":")) + "\n" for r in rows)


def emit(fixture_paths: list[Path], out_dir: Path, started_at: str, finished_at: str) -> dict[str, Any]:
    """Writes exactly four files into out_dir and nothing else."""
    runs = [build_records(json.loads(Path(p).read_text(encoding="utf-8")), started_at, finished_at)
            for p in sorted(map(str, fixture_paths))]
    out_dir.mkdir(parents=True, exist_ok=True)
    files = {
        "job_fetch_evidence.jsonl": _jsonl([r["evidence"] for r in runs]),
        "seen_events.jsonl": _jsonl([s for r in runs for s in r["seen"]]),
        "job_seen_set_summaries.jsonl": _jsonl([r["summary"] for r in runs]),
    }
    manifest = {"contractVersion": CONTRACT_VERSION, "mode": "dry_run", "fetches": len(runs),
                "livePersistence": False, "expiryInput": False, "approvalEvidence": False,
                "files": {n: hashlib.sha256(c.encode()).hexdigest() for n, c in files.items()}}
    files["manifest.json"] = json.dumps(manifest, sort_keys=True, indent=2) + "\n"
    for name, content in files.items():
        (out_dir / name).write_bytes(content.encode("utf-8"))
    return manifest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) Python fetch-evidence emission from fixtures.")
    ap.add_argument("--fixture", action="append", required=True, type=Path)
    ap.add_argument("--out-dir", required=True, type=Path)
    ap.add_argument("--started-at", required=True)
    ap.add_argument("--finished-at", required=True)
    a = ap.parse_args(argv)
    print(json.dumps(emit(a.fixture, a.out_dir, a.started_at, a.finished_at), sort_keys=True, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
