"""Cross-lane board claims for the Python lane (24 Dec 2026).

The TypeScript lane and this one fetch overlapping boards with different normalisations and neither knew what the
other was doing. Measured over the 24 hours to 24 Dec 05:30Z: six windows had a run of each lane alive at once, two
with both lanes working, and in one this lane rewrote every row of two boards - greenhouse:airbnb 198 and
greenhouse:figma 152 - minutes after the TypeScript run had written them. This lane's own previous runs updated 0 rows
on those same boards, so the rewrite was caused by the other lane's version, not by the postings changing.

The claim functions live in supabase/migrations/20261224d_ingest_source_claims.sql. This module is the Python half:
claim the boards before fetching them, skip the ones a live run holds, release them at the end.

Off unless INGEST_SOURCE_CLAIMS is on, and fail-open on any error: a claim table that stops the crawl would be worse
than a collision, so the run proceeds as it does today and says so.
"""
from __future__ import annotations

import os
from typing import Any, Iterable

import httpx

CLAIMS_FLAG = "INGEST_SOURCE_CLAIMS"
LANE = "python"
# A claim lives as long as a run can: the cohort budget is well under the job timeout, and a killed runner then blocks
# a board for at most one cycle. No reaper is needed - an expired claim is simply claimable again.
TTL_SECONDS = 7200
CHUNK = 100


def claims_enabled(env: dict[str, str] | None = None) -> bool:
    raw = (env if env is not None else os.environ).get(CLAIMS_FLAG, "")
    return raw.strip().lower() in {"1", "true", "yes"}


CLAIMS_DEGRADED_JOB_TYPE = "ingest_source_claims"


async def record_degraded(
    client: httpx.AsyncClient,
    base_url: str,
    service_key: str,
    run_id: str,
    boards: int,
    reason: str,
) -> bool:
    """Record that a claim call degraded and this run is proceeding unclaimed.

    A degraded claim looks exactly like a healthy run from the outside - boards fetched, rows written, no failure - so
    the warning line alone is not a signal. cron_run_logs is read by job_type, so a row here is counted by the existing
    health read. Never raises: failing to record a degradation must not become one.
    """
    url = f"{base_url.rstrip('/')}/rest/v1/cron_run_logs"
    body = {
        "job_type": CLAIMS_DEGRADED_JOB_TYPE,
        "status": "failed",
        "error_message": f"source claims unavailable, {boards} board(s) fetched unclaimed: {reason}"[:500],
        "metadata": {"lane": LANE, "run_id": run_id, "boards": boards},
    }
    try:
        resp = await client.post(url, headers={**_headers(service_key), "Prefer": "return=minimal"}, json=body)
        return resp.status_code < 300
    except Exception:  # noqa: BLE001 - never let the record of a degradation become one
        return False


def _headers(service_key: str) -> dict[str, str]:
    return {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }


async def claim_boards(
    client: httpx.AsyncClient,
    base_url: str,
    service_key: str,
    source_ids: Iterable[str],
    run_id: str,
    *,
    ttl_seconds: int = TTL_SECONDS,
) -> tuple[set[str], bool]:
    """Claim `source_ids` for `run_id`. Returns (claimed ids, degraded).

    Insert-or-fail in the database, so the ids that come back are the boards this run may fetch. Never raises: a
    failed call returns every id as claimed and degraded=True, which is the behaviour this lane had before claims.
    """
    unique = sorted({str(s) for s in source_ids if s and str(s).strip()})
    claimed: set[str] = set()
    degraded = False
    url = f"{base_url.rstrip('/')}/rest/v1/rpc/ingest_claim_sources"
    for i in range(0, len(unique), CHUNK):
        batch = unique[i : i + CHUNK]
        try:
            resp = await client.post(
                url,
                headers=_headers(service_key),
                json={"p_sources": batch, "p_run": run_id, "p_lane": LANE, "p_ttl_seconds": ttl_seconds},
            )
            if resp.status_code >= 300:
                raise RuntimeError(f"ingest_claim_sources HTTP {resp.status_code}")
            body: Any = resp.json()
            if not isinstance(body, list):
                raise RuntimeError("ingest_claim_sources returned no rows")
            claimed.update(str(x) for x in body)
        except Exception as exc:  # noqa: BLE001 - fail open on purpose, and say so
            degraded = True
            claimed.update(batch)
            print(f"   \u26a0\ufe0f [Source Claims] {exc}: {len(batch)} board(s) proceed unclaimed")
    return claimed, degraded


async def release_boards(
    client: httpx.AsyncClient,
    base_url: str,
    service_key: str,
    source_ids: Iterable[str],
    run_id: str,
) -> int:
    """Release what this run holds and record the visit. Never raises; a stranger's release is a no-op in the database."""
    unique = sorted({str(s) for s in source_ids if s and str(s).strip()})
    released = 0
    url = f"{base_url.rstrip('/')}/rest/v1/rpc/ingest_release_sources"
    for i in range(0, len(unique), CHUNK):
        batch = unique[i : i + CHUNK]
        try:
            resp = await client.post(url, headers=_headers(service_key), json={"p_sources": batch, "p_run": run_id})
            if resp.status_code >= 300:
                raise RuntimeError(f"ingest_release_sources HTTP {resp.status_code}")
            released += int(resp.json() or 0)
        except Exception as exc:  # noqa: BLE001
            print(f"   \u26a0\ufe0f [Source Claims] release failed for {len(batch)} board(s): {exc}")
    return released
