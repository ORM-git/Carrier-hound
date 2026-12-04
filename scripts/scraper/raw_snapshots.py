"""Row 25 first slice: raw source snapshot writer for the Python pipeline (migration 20261130a, NOT APPLIED).

Same contract as src/lib/ingestion/rawSourceSnapshot.ts: the only write path is the service-role RPC
record_raw_source_snapshot; hash and length are recomputed by the database from the bytes.

Disabled unless RAW_SOURCE_SNAPSHOTS_ENABLED=true. run_ingestion.py installs capture_response_hook only when the flag
is on and the run writes (not dry run); otherwise its HTTP client is built exactly as before.
write_snapshot never raises: every outcome is a dict with a status, so a snapshot problem can never stop
ingestion or change the job write. Never stored: request headers, cookies, URL userinfo or
credential-looking query parameters.
"""

from __future__ import annotations

import contextvars
import hashlib
import os
import re
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Mapping
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

HARD_MAX_BYTES = 1_048_576  # identical to the CHECK in 20261130a
_SECRET_PARAM = re.compile(r"key|token|secret|sig|auth|pass|session|cookie|credential|app_id", re.I)
_CONTENT_TYPE = re.compile(r"^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+(\s*;\s*[a-z0-9_.-]+=[^;,\s]{1,60})*$", re.I)
_MISSING = re.compile(r"PGRST202|42883|42P01|could not find|does not exist", re.I)


def _int_env(value: str | None) -> int | None:
    return int(value.strip()) if value and value.strip().isdigit() else None


def snapshot_config(env: Mapping[str, str] | None = None) -> dict[str, Any]:
    env = os.environ if env is None else env
    max_bytes = _int_env(env.get("RAW_SOURCE_SNAPSHOT_MAX_BYTES"))
    days = _int_env(env.get("RAW_SOURCE_SNAPSHOT_RETENTION_DAYS"))
    sha = (env.get("GITHUB_SHA") or "").strip()[:12]
    return {
        "enabled": env.get("RAW_SOURCE_SNAPSHOTS_ENABLED") == "true",
        "max_bytes": min(max_bytes, HARD_MAX_BYTES) if max_bytes and max_bytes >= 1 else HARD_MAX_BYTES,
        "retention_days": days if days and 1 <= days <= 180 else None,  # None = database default (proposed 30)
        "mapping_version": (env.get("RAW_SOURCE_SNAPSHOT_MAPPING_VERSION") or f"py:{sha or 'local'}")[:64],
    }


def sanitize_source_url(raw: str) -> str | None:
    """http(s) only; drops userinfo, fragment and credential-looking query parameters."""
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    netloc = parts.hostname + (f":{parts.port}" if parts.port else "")
    query = urlencode([(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if not _SECRET_PARAM.search(k)])
    out = urlunsplit((parts.scheme, netloc, parts.path or "/", query, ""))
    return out if len(out) <= 2048 else None


def sanitize_content_type(raw: str | None) -> str:
    first = str(raw or "").split(",")[0].strip().lower()
    return first if len(first) <= 200 and _CONTENT_TYPE.match(first) else "application/octet-stream"


def _short(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() and len(value.strip()) <= 200 else None


async def write_snapshot(
    client: Any,
    supabase_url: str,
    service_key: str,
    *,
    source_key: str,
    source_url: str,
    content_type: str | None,
    fetched_at: datetime,
    body: bytes,
    external_job_id: str | None = None,
    ingestion_run_id: str | None = None,
    cfg: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    cfg = snapshot_config() if cfg is None else cfg
    if not cfg["enabled"]:
        return {"status": "skipped", "reason": "disabled"}
    if not isinstance(body, (bytes, bytearray)) or not body:
        return {"status": "skipped", "reason": "empty", "bytes": 0}
    size = len(body)
    sha = hashlib.sha256(body).hexdigest()
    if size > cfg["max_bytes"]:  # skipped, never truncated
        return {"status": "skipped", "reason": "oversized", "bytes": size, "sha256": sha}
    key, url = _short(source_key), sanitize_source_url(source_url)
    if not key or not url or not isinstance(fetched_at, datetime) or fetched_at.tzinfo is None:
        return {"status": "skipped", "reason": "invalid_input", "bytes": size, "sha256": sha}

    args: dict[str, Any] = {
        "p_source_key": key,
        "p_source_url": url,
        "p_content_type": sanitize_content_type(content_type),
        "p_fetched_at": fetched_at.isoformat(),
        "p_mapping_version": cfg["mapping_version"],
        "p_payload": "\\x" + bytes(body).hex(),
        "p_external_job_id": _short(external_job_id),
        "p_ingestion_run_id": _short(ingestion_run_id),
    }
    if cfg.get("retention_days"):
        args["p_retention_days"] = cfg["retention_days"]
    headers = {"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"}
    try:
        resp = await client.post(f"{supabase_url.rstrip('/')}/rest/v1/rpc/record_raw_source_snapshot", headers=headers, json=args)
        text = resp.text or ""
        if resp.status_code >= 400:
            if _MISSING.search(text):
                return {"status": "skipped", "reason": "table_missing", "bytes": size, "sha256": sha,
                        "detail": "migration 20261130a not applied"}
            return {"status": "failed", "reason": "write_error", "bytes": size, "sha256": sha,
                    "detail": f"HTTP {resp.status_code}"}
        data = resp.json()
        row = data[0] if isinstance(data, list) and data else data
        if not isinstance(row, dict) or not row.get("snapshot_id"):
            return {"status": "failed", "reason": "write_error", "bytes": size, "sha256": sha, "detail": "no snapshot row returned"}
        return {"status": "written" if row.get("created") else "duplicate", "snapshot_id": str(row["snapshot_id"]),
                "sha256": sha, "bytes": size}
    except Exception as exc:  # never break ingestion
        return {"status": "failed", "reason": "write_error", "bytes": size, "sha256": sha, "detail": type(exc).__name__}


# --- capture + wiring (row 25, second slice) -------------------------------------------------------------------
MAX_CAPTURES_PER_SOURCE = 25  # same bound as the TS capture scope
_capture: contextvars.ContextVar[list[dict[str, Any]] | None] = contextvars.ContextVar("raw_snapshot_capture", default=None)


def client_hooks(cfg: Mapping[str, Any], *, dry_run: bool, has_credentials: bool) -> dict[str, Any]:
    """httpx.AsyncClient kwargs. Flag off, dry run or no write credentials: {} (client unchanged)."""
    if not cfg.get("enabled") or dry_run or not has_credentials:
        return {}
    return {"event_hooks": {"response": [capture_response_hook]}}


async def capture_response_hook(response: Any) -> None:
    """httpx response hook. Keeps 2xx bodies only inside a with_capture scope (max 25 per source); never raises."""
    bucket = _capture.get()
    if bucket is None or len(bucket) >= MAX_CAPTURES_PER_SOURCE or not 200 <= response.status_code < 300:
        return
    try:
        body = await response.aread()
        bucket.append({"url": str(response.request.url), "content_type": response.headers.get("content-type"),
                       "fetched_at": datetime.now(timezone.utc), "body": body})
    except Exception:  # a capture problem never changes the fetch
        return


def with_capture(source_key: str, coro_factory: Callable[[], Awaitable[Any]],
                 writer: Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]],
                 sink: list[dict[str, Any]]) -> Callable[[], Awaitable[Any]]:
    """Runs one source's fetch inside its own capture scope, then writes what it captured.

    The fetch result (or exception) is returned/raised unchanged. Writes happen after the scope closes, so the RPC
    response itself is never captured. Every write outcome goes to `sink`; a writer error is recorded, never raised.
    """
    async def run() -> Any:
        token = _capture.set([])
        try:
            return await coro_factory()
        finally:
            bucket = _capture.get() or []
            _capture.reset(token)
            for item in bucket:
                try:
                    res = await writer(source_key, item)
                except Exception as exc:
                    res = {"status": "failed", "reason": "write_error", "detail": type(exc).__name__}
                sink.append({"source": source_key, **res})
    return run


def summarize(results: list[dict[str, Any]]) -> dict[str, int]:
    out: dict[str, int] = {}
    for r in results:
        k = r.get("status", "unknown") if r.get("status") != "skipped" else f"skipped_{r.get('reason', 'unknown')}"
        out[k] = out.get(k, 0) + 1
    return out
