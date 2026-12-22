"""Shared pre-persistence validator for public.jobs rows (mirrors the LIVE CHECK constraints).

Rows are checked before any batch is sent: a row that would violate a CHECK is rejected individually
and reported (source key + field + reason, never the raw row), so valid rows still persist. Only known
semantic aliases are mapped (salary_period year/month/hour); everything else outside the allowed set is
rejected, never coerced. NULL passes a CHECK, so None stays None (truthful unknown).
"""

from __future__ import annotations

import json
import math
import re
from datetime import datetime, timedelta, timezone
from typing import Any

# How long a job stays live after the last fetch that listed it. The same 7 days the TS write path stamps
# (src/lib/ingest/jobExpiry.ts) and the window cleanup.ts expires an unseen row on, so both ingest lanes and
# the cleanup rule agree about what expires_at means.
JOB_EXPIRY_DAYS = 7


def expires_at_for_fetch(fetch_instant: datetime) -> str:
    """The expires_at a write stamps for a job the fetch instant `fetch_instant` saw listed."""
    if fetch_instant.tzinfo is None:
        fetch_instant = fetch_instant.replace(tzinfo=timezone.utc)
    return (fetch_instant + timedelta(days=JOB_EXPIRY_DAYS)).astimezone(timezone.utc).isoformat()


# public.jobs CHECK constraints (NOT VALID ones still apply to new/updated rows).
ALLOWED: dict[str, frozenset[Any]] = {
    "job_type": frozenset({"job", "internship", "full-time", "part-time", "contract", "other"}),
    "remote_eligibility": frozenset({"worldwide", "country_restricted", "unknown"}),
    "remote_scope": frozenset({"remote", "hybrid", "onsite", "any"}),
    "role_category": frozenset({"SDE", "AI_ML", "CLOUD", "DATA", "OTHER"}),
    "seniority": frozenset({"entry", "mid", "senior", "staff", "lead", "director", "unknown"}),
    "source_priority": frozenset({1, 2}),
    "source_type": frozenset({
        "ats", "api", "feed", "direct", "greenhouse", "lever", "ashby", "smartrecruiters", "workday",
        "amazon", "microsoft", "jobspy", "arbeitnow", "adzuna",
    }),
    "status": frozenset({"active", "expired"}),
    "salary_period": frozenset({"yearly", "monthly", "hourly"}),
}

SALARY_PERIOD_ALIASES = {"year": "yearly", "month": "monthly", "hour": "hourly"}

# The only unique violation that is a row-level duplicate (another row already owns this apply URL).
APPLY_URL_CONSTRAINT = "jobs_apply_url_unique"


def _non_finite(value: Any) -> bool:
    """NaN/inf as a number or as a string ("nan", "inf", "-Infinity"): not a salary anyone stated."""
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return not math.isfinite(float(value))
    if isinstance(value, str):
        try:
            return not math.isfinite(float(value.strip()))
        except ValueError:
            return False
    return False


def sanitize_salaries(jobs: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """A non-finite salary bound means the source stated no usable salary: keep the job, null the whole
    salary (min, max, period) and report it. Never invents a value."""
    out: list[dict[str, Any]] = []
    sanitized: list[dict[str, Any]] = []
    for job in jobs:
        if _non_finite(job.get("salary_min")) or _non_finite(job.get("salary_max")):
            job = {**job, "salary_min": None, "salary_max": None, "salary_period": None}
            sanitized.append(rejection(job, "sanitize", "non-finite salary set to null"))
        out.append(job)
    return out, sanitized


# A posted_at this far ahead of now is not a posting time. Board feeds publish date-only fields (Date_Opened
# and friends) that a writer stores verbatim, and a placeholder or a future-dated opening pins the row to the
# top of the guest feed under newest-sort until the date arrives. A day of tolerance keeps a board's clock
# skew out of it.
FUTURE_POSTED_AT_TOLERANCE = timedelta(days=1)
POSTED_AT_CLAMPED = "_posted_at_clamped"


def parse_timestamp(value: Any) -> datetime | None:
    """ISO-8601 to an aware UTC datetime, or None. A naive value is UTC, the same rule as _normalize_iso_date."""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)


def sanitize_future_posted_at(
    jobs: list[dict[str, Any]], now: datetime | None = None, tolerance: timedelta = FUTURE_POSTED_AT_TOLERANCE
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """A posted_at more than `tolerance` in the future is replaced by the row's own first-seen (first_seen_at,
    else last_seen_at, which the row builder sets to the fetch time), and the row is marked so an update of an
    existing row keeps the date it already has instead of being re-dated on every run. The row is never
    rejected and nothing is clamped to now: a date problem must not lose the job, and now() would keep moving.
    A date in the past, midnight or not, is untouched: this only fires on a value ahead of the clock."""
    cutoff = (now or datetime.now(timezone.utc)) + tolerance
    out: list[dict[str, Any]] = []
    sanitized: list[dict[str, Any]] = []
    for job in jobs:
        posted = parse_timestamp(job.get("posted_at"))
        if posted is None or posted <= cutoff:
            out.append(job)
            continue
        first_seen = parse_timestamp(job.get("first_seen_at")) or parse_timestamp(job.get("last_seen_at"))
        job = {**job, "posted_at": first_seen.isoformat() if first_seen else None, POSTED_AT_CLAMPED: True}
        sanitized.append(rejection(job, "sanitize", "posted_at in the future replaced by first seen"))
        out.append(job)
    return out, sanitized


def normalize_salary_period(raw: Any) -> Any:
    """Canonical salary_period for a known alias; None stays None; anything else is returned unchanged
    so validate_job_row rejects it (never invented, never silently coerced)."""
    if raw is None:
        return None
    if isinstance(raw, str):
        key = raw.strip().lower()
        if key in ALLOWED["salary_period"]:
            return key
        if key in SALARY_PERIOD_ALIASES:
            return SALARY_PERIOD_ALIASES[key]
    return raw


def source_key(row: dict[str, Any]) -> str:
    return f"{row.get('source_id') or row.get('source_type') or '?'}/{row.get('source_job_id') or '?'}"[:160]


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        return None
    return float(value)


def validate_job_row(row: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Returns (row with salary_period canonicalized, problems). Empty problems means persistable."""
    out = dict(row)
    if "salary_period" in out:
        out["salary_period"] = normalize_salary_period(out["salary_period"])
    problems: list[str] = []
    for field, allowed in ALLOWED.items():
        if field not in out or out[field] is None:
            continue
        value = out[field]
        scalar = int if field == "source_priority" else str
        # Shape first: list/dict are unhashable and would raise on set membership. Never echo the value.
        if isinstance(value, bool) or not isinstance(value, scalar):
            problems.append(f"{field}: invalid type {type(value).__name__[:20]}")
        elif value not in allowed:
            problems.append(f"{field}: value not allowed")
    lo, hi = out.get("salary_min"), out.get("salary_max")
    for field, value in (("salary_min", lo), ("salary_max", hi)):
        if value is not None and _number(value) is None:
            problems.append(f"{field}: not a finite number")
    if _number(lo) is not None and _number(hi) is not None and float(lo) > float(hi):
        problems.append("salary_min > salary_max")
    return out, problems


def prevalidate_jobs(jobs: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Splits jobs into (valid, rejected). Rejected entries carry only bounded, redacted diagnostics."""
    valid: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for job in jobs:
        clean, problems = validate_job_row(job)
        if problems:
            rejected.append(rejection(job, "prevalidation", "; ".join(problems)))
        else:
            valid.append(clean)
    return valid, rejected


def rejection(row: dict[str, Any], stage: str, reason: str, code: str | None = None) -> dict[str, Any]:
    return {
        "source_id": str(row.get("source_id") or row.get("source_type") or "")[:120],
        "source_key": source_key(row),
        "stage": stage,
        "code": code,
        "reason": reason[:300],
    }


_CONSTRAINT = re.compile(r'constraint\s+\\?"([A-Za-z0-9_]{1,63})\\?"')


def is_duplicate_apply_url(status: int, body: str) -> bool:
    """Definitive row-level duplicate: 400/409 + SQLSTATE 23505 on jobs_apply_url_unique only."""
    code, reason = db_error_diagnostic(status, body)
    return status in (400, 409) and code == "23505" and reason.endswith(f"constraint {APPLY_URL_CONSTRAINT}")


def db_error_diagnostic(status: int, body: str) -> tuple[str | None, str]:
    """(SQLSTATE code, redacted reason) from a PostgREST error body. Never echoes row values:
    PostgREST 'details' can contain the full failing row, so only code + constraint name are kept."""
    code: str | None = None
    try:
        data = json.loads(body)
        if isinstance(data, dict) and isinstance(data.get("code"), str):
            code = data["code"][:10]
        message = str(data.get("message") or "") if isinstance(data, dict) else ""
    except (ValueError, TypeError):
        message = ""
    match = _CONSTRAINT.search(message)
    constraint = match.group(1) if match else None
    reason = f"HTTP {status}" + (f" code {code}" if code else "") + (f" constraint {constraint}" if constraint else "")
    # Only this exact, fixed PostgREST message is labelled; any other PGRST102 body stays generic.
    if status == 400 and code == "PGRST102" and message == KEY_MISMATCH_MESSAGE:
        reason += " (all object keys must match)"
    return code, reason


# PostgREST's bulk-insert rejection when the objects of one JSON array have different keys.
KEY_MISMATCH_MESSAGE = "All object keys must match"
MAX_KEY_SET_GROUPS = 5
MAX_MISSING_NAMES = 10


def key_set_summary(rows: list[dict[str, Any]], allowed: set[str]) -> str:
    """Batch size and its allowed-column key-set groups (count + columns missing vs the batch union).
    Only allowed column NAMES appear, never values, ids or other keys; bounded in groups and names."""
    groups: dict[frozenset[str], int] = {}
    for row in rows:
        k = frozenset(c for c in row if c in allowed)
        groups[k] = groups.get(k, 0) + 1
    union: frozenset[str] = frozenset().union(*groups) if groups else frozenset()
    parts = []
    for k, n in list(groups.items())[:MAX_KEY_SET_GROUPS]:
        missing = sorted(union - k)
        names = ", ".join(missing[:MAX_MISSING_NAMES]) + (", ..." if len(missing) > MAX_MISSING_NAMES else "")
        parts.append(f"{n} rows missing [{names}]" if missing else f"{n} rows missing none")
    more = len(groups) - MAX_KEY_SET_GROUPS
    text = f"batch {len(rows)} rows, {len(groups)} key set(s)"
    return text + (": " + "; ".join(parts) if parts else "") + (f"; +{more} more" if more > 0 else "")
