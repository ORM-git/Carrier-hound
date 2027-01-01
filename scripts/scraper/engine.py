"""Async orchestration and set-diff database upsert engine."""

from __future__ import annotations

import argparse
import asyncio
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

import httpx

from .required_years import REQUIRED_YEARS_SOURCE_DESCRIPTION, extract_required_years
from .fetchers import (
    fetch_amazon_jobs,
    fetch_ashby,
    fetch_greenhouse,
    fetch_lever,
    fetch_microsoft_jobs,
    fetch_smartrecruiters,
    fetch_workday_cxs,
    enrich_greenhouse_pay_transparency,
)
from .persistence import (POSTED_AT_CLAMPED, db_error_diagnostic, expires_at_for_fetch, is_duplicate_apply_url,
                          key_set_summary, parse_timestamp, prevalidate_jobs, rejection, sanitize_future_posted_at,
                          sanitize_salaries)
from .ingest_windows import seen_within_stamp_window
from .rate_limiter import PerHostRateLimiter, redact_sensitive_params
from .salary_normalization import SALARY_NORMALIZATION_FIELDS, salary_normalization_columns

DEFAULT_SEEDS_PATH = Path(__file__).resolve().parent / "company_seeds.json"


def find_repo_root() -> Path:
    """Finds repository root by searching upward for .git or package.json."""
    curr = Path(__file__).resolve().parent
    for _ in range(5):
        if (curr / ".git").exists() or (curr / "package.json").exists():
            return curr
        if curr.parent == curr:
            break
        curr = curr.parent
    return Path(__file__).resolve().parents[2]


def load_dotenv_into_env() -> None:
    """Populates os.environ from .env and .env.local at repo root if not set."""
    root = find_repo_root()
    for fname in (".env", ".env.local"):
        fpath = root / fname
        if not fpath.exists():
            continue
        try:
            for line in fpath.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if not s or s.startswith("#") or "=" not in s:
                    continue
                k, v = s.split("=", 1)
                k_clean = k.strip()
                if k_clean not in os.environ:
                    os.environ[k_clean] = v.strip().strip('"').strip("'")
        except Exception:
            pass


WRITE_FLAG = "--write-to-database"


class WriteAuthorizationError(RuntimeError):
    """Write mode was requested without valid Supabase credentials. Never carries the credential values."""


def validate_row_cap(
    *,
    dry_run: bool,
    max_rows: int | None,
    no_expire: bool = True,
    allow_uncapped: bool = False,
    allow_expire: bool = False,
) -> None:
    if max_rows is not None and (isinstance(max_rows, bool) or not isinstance(max_rows, int) or max_rows <= 0):
        raise WriteAuthorizationError("ingestion refused: --max-rows must be a positive integer")
    if not dry_run and max_rows is None and not allow_uncapped:
        raise WriteAuthorizationError("write mode refused: an explicit positive --max-rows cap is required")
    if not no_expire and not allow_expire:
        raise WriteAuthorizationError("ingestion refused: expiry requires the explicit --expire flag")
    if not no_expire and dry_run:
        raise WriteAuthorizationError("expiry refused: --expire requires --write-to-database")
    if not no_expire and max_rows is not None:
        raise WriteAuthorizationError("expiry refused: capped runs cannot expire jobs")


def select_unique_jobs(jobs: list[dict[str, Any]], max_rows: int | None) -> list[dict[str, Any]]:
    """Deduplicate and cap canonical source identities in stable key order."""
    selected_by_identity: dict[tuple[str, str], tuple[tuple[int, str], dict[str, Any]]] = {}
    for job in jobs:
        source_job_id = str(job.get("source_job_id") or "").strip()
        source_key = str(job.get("source_id") or job.get("source_type") or "").strip()
        if not source_job_id or not source_key:
            continue
        identity = (source_key, source_job_id)
        rank = (
            int(job.get("source_priority", 2)),
            json.dumps(job, ensure_ascii=False, sort_keys=True, default=str, separators=(",", ":")),
        )
        current = selected_by_identity.get(identity)
        if current is None or rank < current[0]:
            selected_by_identity[identity] = (rank, dict(job))
    ordered = [selected_by_identity[key][1] for key in sorted(selected_by_identity)]
    return ordered if max_rows is None else ordered[:max_rows]


def ingestion_has_errors(report: dict[str, Any]) -> bool:
    db = report.get("db") if isinstance(report.get("db"), dict) else {}
    expiry_reports = report.get("expiry_reports") if isinstance(report.get("expiry_reports"), list) else []
    return bool(
        report.get("errors")
        or report.get("failed_sources")
        or db.get("persistence_failed")
        or db.get("write_errors")
        or report.get("rejected")
        or db.get("rejected")
        or any(item.get("status") == "failed" for item in expiry_reports if isinstance(item, dict))
    )


def resolve_write_credentials() -> tuple[str, str]:
    """Fail-closed credential check for write mode, run before any network call."""
    url = (os.environ.get("NEXT_PUBLIC_SUPABASE_URL") or os.environ.get("SUPABASE_URL") or "").strip()
    key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or os.environ.get("SUPABASE_SERVICE_KEY") or "").strip()
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise WriteAuthorizationError("write mode refused: NEXT_PUBLIC_SUPABASE_URL/SUPABASE_URL must be set to an https URL")
    if len(key) < 20 or any(ch.isspace() for ch in key):
        raise WriteAuthorizationError("write mode refused: SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SERVICE_KEY is missing or malformed")
    return url, key


def add_write_mode_arguments(parser: argparse.ArgumentParser) -> None:
    """Dry-run is the default; write, uncapped, and expiry modes need explicit opt-ins."""
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Fetch and normalize only; never writes (the default)")
    mode.add_argument(WRITE_FLAG, dest="write_to_database", action="store_true",
                      help="Explicitly authorize company/job writes (requires valid Supabase service credentials)")
    parser.add_argument("--production", action="store_true", help="Allow uncapped writes when combined with --write-to-database")
    parser.add_argument("--max-rows", type=int, default=None, help="Hard cap on unique canonical job identities selected globally")
    expiry = parser.add_mutually_exclusive_group()
    expiry.add_argument("--no-expire", dest="no_expire", action="store_true", help="Keep stale-job expiry disabled (the default)")
    expiry.add_argument("--expire", dest="no_expire", action="store_false", help="Enable stale-job expiry (uncapped write mode only)")
    parser.set_defaults(no_expire=True)


def dry_run_from_args(args: argparse.Namespace) -> bool:
    if not args.write_to_database:
        print(f"[mode] DRY-RUN: nothing will be written. Pass {WRITE_FLAG} to authorize writes.", file=sys.stderr)
        return True
    return False


def load_company_seeds(path: str | Path = DEFAULT_SEEDS_PATH) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


YEARS_COLUMNS_ENV = "CM_REQUIRED_YEARS_COLUMNS"
YEARS_FIELDS = ("min_experience_years", "max_experience_years", "experience_years_source")

# Columns with a value the payload never states, only the database default. A payload that leaves one None is
# not claiming it changed, so the stored value is carried instead of compared against it. Measured 12 Dec 2026:
# remote_eligibility defaults to 'unknown', no Workday payload sets it, and None rendered as "" against "unknown"
# in the content fingerprint, so all 40 heidelberg rows re-fetched minutes after a write came back to_update and
# none unchanged while every persisted column matched. "Unchanged 0" was structural, not a change count.
UNSTATED_FIELDS = ("remote_eligibility",)
YEARS_SELECT = ",min_experience_years,max_experience_years,experience_years_source"


def years_columns_enabled() -> bool:
    """Owner switch, off by default: the jobs years columns are written only after the owner has applied
    migration 20261126b and set CM_REQUIRED_YEARS_COLUMNS=1. Until then nothing about years is selected,
    sent or compared, so ingestion behaves exactly as before."""
    return os.environ.get(YEARS_COLUMNS_ENV, "").strip() == "1"


def apply_required_years(jobs: list[dict[str, Any]]) -> None:
    """Fill min/max_experience_years from the description when it states one unambiguous requirement.
    A job with no extractable bound gets no years keys at all (never an explicit null), so nothing existing is erased."""
    for job in jobs:
        bounds = extract_required_years(job.get("description"))
        if bounds is None:
            continue
        lo, hi = bounds
        job["min_experience_years"] = lo
        job["max_experience_years"] = hi
        job["experience_years_source"] = REQUIRED_YEARS_SOURCE_DESCRIPTION


def keep_existing_years(job: dict[str, Any], existing: dict[str, Any]) -> None:
    """Never replace a bound with nothing, and never replace a bound another source verified (any source other
    than 'description') with one parsed from text."""
    has_existing = existing.get("min_experience_years") is not None or existing.get("max_experience_years") is not None
    if not has_existing:
        return
    verified = (existing.get("experience_years_source") or "description") != "description"
    if verified or (job.get("min_experience_years") is None and job.get("max_experience_years") is None):
        for f in YEARS_FIELDS:
            job[f] = existing.get(f)


def fingerprint_instant(value: Any) -> str:
    """A timestamp compared as an instant, not as a string.

    A source states its own offset ("2026-10-25T22:42:49-04:00") and Postgres stores that moment in UTC
    ("2026-10-26T02:42:49+00:00"). Compared as strings they never match, so every row the pipeline re-read
    counted as changed and was rewritten on every run: 6,372 full-row updates for 6,618 rows and zero
    unchanged on the 2026-12-11 non-workday cohort. Normalising here changes only the comparison - what gets
    written is untouched.
    """
    if value is None:
        return ""
    if isinstance(value, datetime):
        ts = value
    else:
        text = str(value).strip()
        if not text:
            return ""
        try:
            ts = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return text  # unparseable: compare as before rather than pretend it matches
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")


def compute_content_fingerprint(row: dict[str, Any]) -> str:
    """Fingerprint of all mutable job fields used for set-diff comparison."""
    skills = sorted(str(s).strip().lower() for s in (row.get("skills") or []) if str(s).strip())
    kws = sorted(str(k).strip().lower() for k in (row.get("top_keywords") or []) if str(k).strip())
    parts = [
        str(row.get("company") or "").strip(),
        str(row.get("company_id") or "").strip(),
        str(row.get("title") or "").strip(),
        fingerprint_instant(row.get("posted_at")),
        str(row.get("description") or "").strip(),
        str(row.get("location") or "").strip(),
        str(row.get("country") or "").strip(),
        str(row.get("country_code") or "").strip(),
        str(row.get("currency") or "").strip(),
        str(bool(row.get("remote") if row.get("remote") is not None else row.get("is_remote", False))),
        str(bool(row.get("is_remote") if row.get("is_remote") is not None else row.get("remote", False))),
        str(row.get("remote_scope") or "").strip(),
        str(row.get("remote_eligibility") or "").strip(),
        str(row.get("job_type") or "").strip(),
        str(row.get("role_category") or "").strip(),
        str(row.get("status") or "active").strip(),
        str(bool(row.get("is_active", True))),
        str(bool(row.get("verified", False))),
        str(row.get("logo_url") or "").strip(),
        str(row.get("apply_url") or "").strip(),
        str(row.get("salary_text") or "").strip(),
        str(row.get("salary_min") or ""),
        str(row.get("salary_max") or ""),
        # No-salary rows carry no period (legacy rows default to yearly): never churn them on that alone.
        str(row.get("salary_period") or "").strip().lower() if (row.get("salary_text") or row.get("salary_min") or row.get("salary_max")) else "",
        str(row.get("canonical_domain") or "").strip().lower(),
        str(row.get("source_id") or "").strip(),
        str(row.get("source_url") or "").strip(),
        str(int(row.get("source_priority") or 2)),
        ",".join(kws),
        "|".join(str(row.get(f) if row.get(f) is not None else "") for f in YEARS_FIELDS),
        ",".join(skills),
    ]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


def diff_writes_enabled() -> bool:
    """INGEST_DIFF_WRITES: send only the columns whose stored value actually changed.

    Off by default. When on, an update that changes no indexed column becomes a HOT update, which is
    the difference between a new index entry per row and none. Flipped on only after a measured
    n_tup_hot_upd comparison on the same ingest volume.
    """
    return str(os.environ.get("INGEST_DIFF_WRITES", "")).strip().lower() in {"1", "true", "on", "yes"}


def _normalise_for_compare(value: Any) -> tuple[str, Any]:
    if isinstance(value, bool):
        return ("bool", value)
    if isinstance(value, (int, float)):
        return ("num", float(value))
    if isinstance(value, (list, tuple)):
        return ("list", [str(v) for v in value])
    if isinstance(value, dict):
        return ("dict", json.dumps(value, sort_keys=True, default=str))
    if isinstance(value, str):
        return ("str", value)
    if value is None:
        return ("none", None)
    return ("other", str(value))


def values_equal(existing_value: Any, incoming_value: Any) -> bool:
    """Type-aware equality: 1, 1.0 and a JSON number from PostgREST are the same value; a list is compared
    element by element as strings so a keyword list that did not change does not force a write."""
    return _normalise_for_compare(existing_value) == _normalise_for_compare(incoming_value)


# Columns derived from a posting's body. A run that fetched no body omits all three rather than writing empties over
# the stored ones: skills and top_keywords are computed from the description, so an empty description would empty them
# too. See the update path in sync_jobs_set_diff.
BODY_DERIVED_COLUMNS = ("description", "skills", "top_keywords")


def should_replace_stored_body(stored: Any, incoming: Any) -> bool:
    """True when this run's body should be written over the stored one.

    Deliberately the mirror of `shouldReplaceStoredBody` in `src/lib/ingest/descriptionWrite.ts`: same argument order
    (stored first) and same polarity (True means write). A swapped call in either language degrades to always-write,
    which is the erasure bug this guard exists to stop, so the two lanes must not differ in either respect.

    * no incoming body - None, "", or whitespace. The run did not fetch one (24 Dec 2026, 19fc8275e): an adapter that
      could not read a posting body puts "" in the row, and sending that is a write that erases the stored text.
    * identical to the stored body: not a write. The ingest re-reads the stored body on every visit that touches a row,
      and with INGEST_DIFF_WRITES off - its default - that identical body would be written on every one of those
      visits. The TS lane measured 48 GB of WAL in thirteen days doing exactly that (pg_stat_statements, statement
      4630209700373934866) for bytes already stored; this lane would pay the same bill.
    * shorter than the stored body - a summary, a stub, or a listing-page teaser. A shorter body is never a fuller
      body, and writing it loses text no later fetch can restore. The TS lane has refused this since 21 Dec
      (`scripts/ingest.ts`: "a shorter incoming body is not written at all").
    * otherwise a write, including equal length with different text - same length is not the same text, and refusing
      it would freeze a row on a body that is wrong rather than short - and an empty store, where the first body given
      is an improvement however short.
    """
    next_body = str(incoming or "").strip()
    if not next_body:
        return False
    current = str(stored or "").strip()
    if next_body == current:
        return False
    return len(next_body) >= len(current)


def is_absent_country_code(value: Any) -> bool:
    """NULL, empty or whitespace-only: the fetch did not place the posting. Same test as the TS lane's isAbsentCountryCode."""
    return value is None or (isinstance(value, str) and value.strip() == "")


def keep_stored_country_code(job: dict[str, Any], existing: dict[str, Any] | None) -> None:
    """An absent country code must not destroy a stored one (owner, 29 Dec 2026).

    Every fetcher builds `country_code` from what it could place, and None when it could place nothing; the update
    PATCH sent that None over the code the row already held, so any backfill was undone by the next run that re-read
    the posting. The rule, and nothing wider: an incoming NULL, empty or whitespace-only code keeps a stored non-blank
    one; an incoming code always replaces the stored one, including a different code. Applied before the fingerprint
    comparison, so a row whose only difference is the missing code is unchanged and not written, and again on the
    PATCH itself. The TS lane has the same rule (scripts/utils/storedCountryCode.ts).
    """
    if not existing or "country_code" not in job:
        return
    if not is_absent_country_code(job.get("country_code")):
        return
    stored = existing.get("country_code")
    if is_absent_country_code(stored):
        return
    job["country_code"] = stored


def changed_columns_only(payload: dict[str, Any], existing: dict[str, Any]) -> dict[str, Any]:
    """Keep only the columns whose stored value differs from the payload.

    last_seen_at is always kept: it is the freshness mark the run exists to refresh, and it is not an
    indexed column, so writing it alone leaves the update HOT. A column the select did not return is
    kept, because "not known" is not "unchanged".
    """
    changed: dict[str, Any] = {}
    for key, value in payload.items():
        if key == "last_seen_at":
            changed[key] = value
        elif key not in existing:
            changed[key] = value
        elif not values_equal(existing.get(key), value):
            changed[key] = value
    return changed


def partition_set_diff(
    incoming_jobs: list[dict[str, Any]],
    existing_rows: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[tuple[str, dict[str, Any]]], list[str]]:
    """
    Set-diff partitioning:
    Returns (to_insert, to_update [(existing_id, payload)], unchanged_ids).
    - Deduplicates the incoming batch by board identity (source_id, source_job_id), legacy
      (source_type, source_job_id) when source_id is absent; higher priority (lower number) wins.
    - Matches existing DB rows by exact (source_id, source_job_id). The legacy fallback
      (source_type, source_job_id) only considers rows whose source_id IS NULL, and only when the
      match is unambiguous: exactly one such legacy row, exactly one incoming board claiming that
      native id, and the incoming board's vendor equals the row's source_type. Anything else inserts:
      a row with a different non-null source_id is never updated (greenhouse:b/42 never overwrites
      greenhouse:a/42).
      dedupe_hash is advisory (#643 contract): two boards with the same hash coexist, never merged.
    - Only emits writes for brand-new jobs or jobs whose content fingerprint / priority changed.
    """
    deduped_incoming: dict[str, dict[str, Any]] = {}
    for job in incoming_jobs:
        if not job.get("source_job_id"):
            deduped_incoming[f"no-id:{len(deduped_incoming)}"] = job  # no identity: never collapse
            continue
        key = f"{job.get('source_id') or job.get('source_type')}:{job.get('source_job_id')}"
        prev = deduped_incoming.get(key)
        if prev is None or int(job.get("source_priority", 2)) < int(prev.get("source_priority", 2)):
            deduped_incoming[key] = job

    by_source_id_key: dict[tuple[str, str], dict[str, Any]] = {}
    legacy_rows: dict[tuple[str, str], list[dict[str, Any]]] = {}  # source_id IS NULL rows only
    for ex in existing_rows:
        src_id = str(ex.get("source_id") or "")
        st = str(ex.get("source_type") or "")
        sid = str(ex.get("source_job_id") or "")
        if src_id and sid:
            by_source_id_key[(src_id, sid)] = ex
        elif st and sid:
            legacy_rows.setdefault((st, sid), []).append(ex)

    # Boards in this batch claiming each legacy (source_type, source_job_id): >1 means we cannot tell
    # which board a NULL-board legacy row belongs to.
    boards_per_legacy_key: dict[tuple[str, str], set[str]] = {}
    for job in deduped_incoming.values():
        st, sid = str(job.get("source_type") or ""), str(job.get("source_job_id") or "")
        if st and sid:
            boards_per_legacy_key.setdefault((st, sid), set()).add(str(job.get("source_id") or ""))

    to_insert: list[dict[str, Any]] = []
    to_update: list[tuple[str, dict[str, Any]]] = []
    unchanged_ids: list[str] = []

    for job in deduped_incoming.values():
        src_id_key = (str(job.get("source_id") or ""), str(job.get("source_job_id") or ""))
        s_key = (str(job.get("source_type") or ""), str(job.get("source_job_id") or ""))

        # Exact board identity first; then the guarded NULL-board legacy fallback.
        existing = None
        if src_id_key[0] and src_id_key[1]:
            existing = by_source_id_key.get(src_id_key)
        if existing is None and s_key[0] and s_key[1]:
            candidates = legacy_rows.get(s_key, [])
            vendor = src_id_key[0].split(":", 1)[0] if src_id_key[0] else s_key[0]
            if len(candidates) == 1 and len(boards_per_legacy_key.get(s_key, ())) == 1 and vendor == s_key[0]:
                existing = candidates[0]

        if existing is None:
            # A new row's first_seen_at is this fetch, so its posting date is not later than this fetch (row 281).
            posted, seen = parse_timestamp(job.get("posted_at")), parse_timestamp(job.get("last_seen_at"))
            if posted is not None and seen is not None and posted > seen:
                job["posted_at"] = job["last_seen_at"]
            to_insert.append(job)
            continue

        ex_id = str(existing["id"])
        job["_existing_id"] = ex_id
        if job.pop(POSTED_AT_CLAMPED, False) and parse_timestamp(existing.get("posted_at")) is not None:
            # The feed keeps publishing a future date. A row that already has a usable date keeps it rather than
            # being re-dated to this run's fetch time on every cycle; only a row with nothing better takes the clamp.
            job.pop("posted_at", None)
        if not job.get("posted_at") and existing.get("posted_at"):
            job["posted_at"] = existing["posted_at"]
        # Owner, 15 Dec: a row's posting date never moves FORWARD. Measured live that day on page 1 of the feed:
        # 22 of 50 rows carried a posted_at later than their own first_seen_at, by 119-165 hours - a job first seen
        # seven days ago claiming it had been posted three hours ago, because a later ingest wrote its own date over
        # the stored one. That date feeds the recency factor of the match score (100 * 0.5^(hours/72)), so a
        # re-stamped row scores as if it were brand new, which is how half a feed reached the top of the curve.
        # A source that corrects itself BACKWARDS (a genuinely older date) is still honoured: it moves the row down
        # the feed, which is the safe direction. A row with no stored date takes the incoming one, as before.
        existing_posted = parse_timestamp(existing.get("posted_at"))
        first_seen = parse_timestamp(existing.get("first_seen_at"))
        incoming_posted = parse_timestamp(job.get("posted_at"))
        if existing_posted is not None and incoming_posted is not None and incoming_posted > existing_posted:
            job["posted_at"] = existing["posted_at"]
        # first_seen_at is a floor on the row's age: nothing we learn later can make it fresher than the moment we
        # first saw it. This also covers a row whose stored posted_at is missing but whose first_seen_at is not.
        kept_posted = parse_timestamp(job.get("posted_at"))
        if kept_posted is not None and first_seen is not None and kept_posted > first_seen:
            job["posted_at"] = existing.get("posted_at") or existing.get("first_seen_at")
        if years_columns_enabled():
            keep_existing_years(job, existing)
        ex_priority = int(existing.get("source_priority") or 2)
        in_priority = int(job.get("source_priority") or 2)

        # Never downgrade an existing Direct ATS row (priority 1) with an Aggregator row (priority 2)
        if in_priority > ex_priority:
            unchanged_ids.append(ex_id)
            continue

        # A field this payload does not state cannot be a change (see UNSTATED_FIELDS). Carried before the
        # comparison so it neither forces an update nor gets blanked by the write that follows.
        for field in UNSTATED_FIELDS:
            if job.get(field) is None and existing.get(field) is not None:
                job[field] = existing[field]
        keep_stored_country_code(job, existing)

        if compute_content_fingerprint(job) == compute_content_fingerprint(existing):
            unchanged_ids.append(ex_id)
        else:
            to_update.append((ex_id, job))

    return to_insert, to_update, unchanged_ids


# A 57014 is query_canceled: the database cancelled our statement. On this project that is IO contention under
# the role's statement_timeout (15s then, 150s for service_role now: docs/statement-timeouts.md), not a bad row. Retrying costs a few seconds; counting it as a
# failed write burns the source's write budget, withholds the rest of that source and vetoes expiry, which is
# how a saturated database failed the whole non-workday cohort on 2026-12-11.
STATEMENT_TIMEOUT_RETRY_DELAYS: tuple[float, ...] = (1.0, 3.0)


def is_statement_timeout(resp: httpx.Response) -> bool:
    """True only when the database itself cancelled the statement (SQLSTATE 57014)."""
    return resp.status_code >= 500 and "57014" in (resp.text or "")


class SupabaseSetDiffWriter:
    """PostgREST writer performing safe set-diff upserts in batches of 50."""

    def __init__(self, supabase_url: str, service_key: str) -> None:
        self._supabase_url = supabase_url
        self._service_key = service_key
        self.base_url = supabase_url.rstrip("/") + "/rest/v1"
        self.headers = {
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }
        self.write_errors: list[str] = []
        self.tolerated_write_errors: list[str] = []
        self.write_errors_by_source: dict[str, list[str]] = {}
        self.failed_writes: int = 0
        self.persistence_failed: bool = False
        # A per-source budget crossing stops that source's remaining rows, not the cohort's writes.
        # A hard stop (lookup, touch or non-row failure) still ends this run's writes.
        self.stopped_sources: set[str] = set()
        self.hard_stop: bool = False
        # Row counts per source for this run, used as the denominator of each source's write-error budget.
        self.rows_by_source: dict[str, int] = {}
        self.logo_enqueue: dict[str, Any] = {"requested": 0, "enqueued": 0, "status": "skipped", "coverage": None}
        self._salary_normalization_columns: bool | None = None  # probed once per run

    async def salary_normalization_columns_exist(self, client: httpx.AsyncClient) -> bool:
        """Best-effort probe for the NOT APPLIED proposal's salary columns, like scripts/ingest.ts: any failure
        means 'absent' for this run, so a schema without the proposal keeps working unchanged."""
        if self._salary_normalization_columns is None:
            try:
                resp = await client.get(f"{self.base_url}/jobs", headers=self.headers,
                                        params={"select": ",".join(SALARY_NORMALIZATION_FIELDS), "limit": "1"})
                self._salary_normalization_columns = resp.status_code == 200
            except Exception:
                self._salary_normalization_columns = False
        return self._salary_normalization_columns

    async def record_fetch_evidence(self, client: httpx.AsyncClient, rep: dict[str, Any],
                                    started_at: datetime, finished_at: datetime) -> None:
        """Row 78: persist one source's fetch evidence. Routed through the writer so emission only
        happens on runs that really persist (tests with mocked writers never see an RPC POST).
        Best-effort: never raises, self-disables when the RPC is absent (owner SQL 20261201d)."""
        from . import fetch_evidence_live
        await fetch_evidence_live.emit_fetch_evidence(
            client, self._supabase_url, self._service_key, rep, started_at, finished_at)

    async def sync_companies(
        self,
        client: httpx.AsyncClient,
        jobs: list[dict[str, Any]],
    ) -> dict[str, str]:
        """
        Safely syncs unique companies without overwriting existing high-quality
        logos, canonical domains, or categories with null or lower-quality values.
        """
        companies_by_slug: dict[str, dict[str, Any]] = {}
        for j in jobs:
            slug = j.get("company_slug")
            if not slug or slug in companies_by_slug:
                continue
            companies_by_slug[slug] = {
                "slug": slug,
                "name": j["company"],
                "canonical_domain": j.get("canonical_domain"),
                "domain": j.get("canonical_domain"),
                "category": j.get("company_category"),
                "logo_url": None,  # company-logo contract: raw logos must never be written by Python
                "ats_type": j.get("source"),
                "source_priority": int(j.get("source_priority") or 2),
                "enabled": True,
            }

        if not companies_by_slug:
            return {}

        slugs = list(companies_by_slug.keys())
        quoted = ",".join(f'"{s}"' for s in slugs)
        get_url = f"{self.base_url}/companies?select=id,slug,name,logo_url,domain,canonical_domain,category,ats_type&slug=in.({quoted})"
        try:
            get_resp = await client.get(get_url, headers=self.headers)
            existing_map: dict[str, dict[str, Any]] = {}
            if get_resp.status_code == 200 and isinstance(get_resp.json(), list):
                for row in get_resp.json():
                    if isinstance(row, dict) and "slug" in row:
                        existing_map[row["slug"]] = row
            else:
                self.failed_writes += 1
                self.persistence_failed = True
                self.write_errors.append(f"Companies lookup error {get_resp.status_code if get_resp.status_code != 200 else 'invalid response'}")
                return {}
        except Exception as exc:
            self.write_errors.append(f"Companies lookup exception: {redact_sensitive_params(str(exc))}")
            self.failed_writes += 1
            self.persistence_failed = True
            return {}

        to_insert: list[dict[str, Any]] = []
        company_id_map: dict[str, str] = {slug: row["id"] for slug, row in existing_map.items() if "id" in row}

        for slug, inc in companies_by_slug.items():
            ex = existing_map.get(slug)
            if ex is None:
                insert_payload = {k: v for k, v in inc.items() if k != "source_priority"}
                insert_payload["logo_url"] = None
                to_insert.append(insert_payload)
            else:
                ex_prio = 1 if ex.get("ats_type") in ("greenhouse", "lever", "ashby", "smartrecruiters", "workday", "amazon", "microsoft") else 2
                inc_prio = inc.get("source_priority", 2)
                updates: dict[str, Any] = {}

                # Logos are never written here (company-logo contract): the TS repair worker owns logo_url.

                # Never overwrite canonical domain with null
                if not ex.get("canonical_domain") and inc.get("canonical_domain"):
                    updates["canonical_domain"] = inc["canonical_domain"]
                    updates["domain"] = inc["canonical_domain"]

                # Never downgrade company category
                if not ex.get("category") and inc.get("category"):
                    updates["category"] = inc["category"]
                elif inc_prio == 1 and ex.get("category") in ("OTHER_STARTUPS", "INDIAN_IT_AND_OTHER") and inc.get("category") in ("MNC_BIGTECH", "HIGH_PRODUCT_YC"):
                    updates["category"] = inc["category"]

                if updates:
                    try:
                        upd_resp = await client.patch(
                            f"{self.base_url}/companies?id=eq.{ex['id']}",
                            headers={**self.headers, "Prefer": "return=minimal"},
                            json=updates,
                        )
                        if upd_resp.status_code >= 400:
                            self.failed_writes += 1
                            self.persistence_failed = True
                            self.write_errors.append(f"Company update error {upd_resp.status_code} for {slug}")
                            break
                    except Exception as exc:
                        self.failed_writes += 1
                        self.persistence_failed = True
                        self.write_errors.append(f"Company update exception for {slug}: {redact_sensitive_params(str(exc))}")
                        break

        if to_insert and not self.persistence_failed:
            try:
                ins_resp = await client.post(
                    f"{self.base_url}/companies",
                    headers={**self.headers, "Prefer": "return=representation"},
                    json=to_insert,
                )
                if ins_resp.status_code >= 400:
                    self.failed_writes += len(to_insert)
                    self.persistence_failed = True
                    self.write_errors.append(f"Company insert error: {db_error_diagnostic(ins_resp.status_code, ins_resp.text)[1]}")
                else:
                    try:
                        data = ins_resp.json()
                    except ValueError:
                        data = None
                    confirmed = [row for row in data if isinstance(row, dict) and row.get("slug") and row.get("id")] if isinstance(data, list) else []
                    if len(confirmed) != len(to_insert):
                        self.failed_writes += len(to_insert) - len(confirmed) or 1
                        self.persistence_failed = True
                        self.write_errors.append("Company insert response did not confirm every row")
                    else:
                        for row in confirmed:
                            company_id_map[row["slug"]] = row["id"]
            except Exception as exc:
                self.failed_writes += len(to_insert)
                self.persistence_failed = True
                self.write_errors.append(f"Company insert exception: {redact_sensitive_params(str(exc))}")

        if not self.persistence_failed:
            # Every company seen is handed over; SQL keeps only those without an eligible hosted logo.
            seen = [company_id_map[slug] for slug in companies_by_slug if slug in company_id_map]
            await self.enqueue_company_logos(client, seen)

        return company_id_map

    async def enqueue_company_logos(self, client: httpx.AsyncClient, company_ids: list[str]) -> None:
        """Hand new / ineligible-logo companies to the shared logo repair loop. Fail-open: never
        marks persistence failed and never raises, so branding can't block job ingestion."""
        ids = sorted({i for i in company_ids if isinstance(i, str) and i})
        origin = self.base_url[: -len("/rest/v1")] if self.base_url.endswith("/rest/v1") else self.base_url
        self.logo_enqueue = {"requested": len(ids), "enqueued": 0, "status": "skipped" if not ids else "pending",
                             "company_ids": ids[:200], "coverage": None}
        for start in range(0, len(ids), 500):
            batch = ids[start:start + 500]
            try:
                resp = await client.post(
                    f"{self.base_url}/rpc/enqueue_company_logos",
                    headers=self.headers,
                    json={"p_ids": batch, "p_origin": origin},
                )
            except Exception as exc:  # noqa: BLE001 - fail-open by design
                self.logo_enqueue["status"] = f"error: {redact_sensitive_params(str(exc))}"
                return
            if resp.status_code == 404 or "PGRST202" in resp.text:
                self.logo_enqueue["status"] = "not-migrated"
                return
            if resp.status_code >= 400:
                self.logo_enqueue["status"] = f"error: HTTP {resp.status_code}"
                return
            try:
                raw_val = resp.json()
            except Exception:  # noqa: BLE001
                self.logo_enqueue["status"] = "invalid: unparseable json"
                return
            if isinstance(raw_val, bool) or not isinstance(raw_val, int):
                val_type = type(raw_val).__name__[:30]
                self.logo_enqueue["status"] = f"invalid: expected integer count, got {val_type}"
                return
            if raw_val < 0:
                self.logo_enqueue["status"] = "invalid: negative enqueue count"
                return
            if raw_val > len(batch):
                self.logo_enqueue["status"] = f"invalid: count exceeds requested ({len(batch)})"
                return
            self.logo_enqueue["enqueued"] += raw_val
        if ids:
            self.logo_enqueue["status"] = "ok"
            # Same coverage / backlog / orphan counts as the TS ingest and the sweep summary.
            try:
                cov = await client.post(f"{self.base_url}/rpc/company_logo_coverage", headers=self.headers, json={"p_origin": origin})
                if cov.status_code < 400:
                    try:
                        cov_val = cov.json()
                    except Exception:
                        self.logo_enqueue["coverage"] = "unknown"
                        self.logo_enqueue["status"] = "invalid: unparseable coverage json"
                        return
                    if isinstance(cov_val, bool) or not isinstance(cov_val, dict):
                        cov_type = type(cov_val).__name__[:30]
                        self.logo_enqueue["coverage"] = "unknown"
                        self.logo_enqueue["status"] = f"invalid: unexpected coverage shape (got {cov_type})"
                        return

                    # Real company_logo_coverage contract (20261122 base + 20261123 review state)
                    base_keys = {
                        "companies_with_active_jobs",
                        "eligible_hosted",
                        "missing_or_ineligible",
                        "pending",
                        "failed",
                        "missing",
                        "queued_retries",
                        "orphan_links",
                    }
                    review_state_keys = {"held", "intentional_initials", "approved"}
                    allowed_keys = base_keys | review_state_keys

                    if not base_keys.issubset(cov_val.keys()):
                        self.logo_enqueue["coverage"] = "unknown"
                        self.logo_enqueue["status"] = "invalid: coverage missing required keys"
                        return

                    unexpected = set(cov_val.keys()) - allowed_keys
                    if unexpected:
                        self.logo_enqueue["coverage"] = "unknown"
                        self.logo_enqueue["status"] = "invalid: unexpected coverage keys"
                        return

                    for k, v in cov_val.items():
                        if isinstance(v, bool) or not isinstance(v, int):
                            self.logo_enqueue["coverage"] = "unknown"
                            self.logo_enqueue["status"] = f"invalid: coverage {k} must be integer"
                            return
                        if v < 0:
                            self.logo_enqueue["coverage"] = "unknown"
                            self.logo_enqueue["status"] = f"invalid: coverage {k} cannot be negative"
                            return

                    self.logo_enqueue["coverage"] = cov_val
            except Exception:  # noqa: BLE001 - reporting only, never fatal
                pass

    async def _send_with_timeout_retry(
        self,
        send: Callable[[], Awaitable[httpx.Response]],
        stats: dict[str, Any] | None = None,
    ) -> httpx.Response:
        """Send a write, retrying only a 57014 the database issued, before anyone counts it as a failure."""
        delays = STATEMENT_TIMEOUT_RETRY_DELAYS
        resp = await send()
        for attempt, delay in enumerate(delays, start=1):
            if not is_statement_timeout(resp):
                return resp
            if stats is not None:
                stats["statement_timeout_retries"] = int(stats.get("statement_timeout_retries") or 0) + 1
            print(
                f"   [Write Retry] statement timeout (57014) on attempt {attempt}, retrying in {delay}s",
                file=sys.stderr,
            )
            if delay > 0:
                await asyncio.sleep(delay)
            resp = await send()
        return resp

    async def _post_jobs(
        self,
        client: httpx.AsyncClient,
        rows: list[dict[str, Any]],
        stats: dict[str, Any] | None = None,
    ) -> tuple[str, Any]:
        """One atomic insert. Returns ("ok", confirmed_rows) / ("check", reason) for a definitive 23514
        rejection (nothing was written) / ("row_error", reason) for a statement timeout (57014), which rejects
        the statement rather than the data / ("error", reason) for anything else, including ambiguous ones."""
        try:
            resp = await self._send_with_timeout_retry(
                lambda: client.post(
                    f"{self.base_url}/jobs",
                    headers={**self.headers, "Prefer": "return=representation"},
                    json=rows,
                ),
                stats,
            )
        except Exception as exc:  # timeout / connection reset: outcome unknown, never retried
            # Type only: exception text can carry the request URL or key.
            return "error", f"Job insert exception: {type(exc).__name__[:40]}"
        if resp.status_code >= 300:
            code, reason = db_error_diagnostic(resp.status_code, resp.text)
            if is_duplicate_apply_url(resp.status_code, resp.text):
                return "duplicate", reason
            if code == "57014":  # statement timeout: the statement was cancelled, the row's data was not judged
                return "row_error", reason
            return ("check" if code == "23514" and resp.status_code == 400 else "error"), reason
        try:
            data = resp.json()
        except ValueError:
            data = None
        return "ok", [row for row in data if isinstance(row, dict) and row.get("id")] if isinstance(data, list) else []

    async def _insert_jobs(
        self,
        client: httpx.AsyncClient,
        to_insert: list[dict[str, Any]],
        db_columns: set[str],
        stats: dict[str, Any],
    ) -> list[dict[str, Any]]:
        """Inserts a batch; returns the source rows confirmed persisted. A definitive 23514 (CHECK), a
        jobs_apply_url_unique 23505, or a statement timeout (57014) rejection of the atomic batch is isolated row
        by row (bounded by the batch size); every other failure stops writes."""
        clean = [{k: v for k, v in row.items() if k in db_columns} for row in to_insert]
        # PostgREST needs one key set per bulk insert. Split into contiguous same-key runs, in order, rather
        # than padding missing columns with null (that would override their DB defaults) or regrouping rows.
        if any(clean[i].keys() != clean[0].keys() for i in range(1, len(clean))):
            persisted: list[dict[str, Any]] = []
            start = 0
            for end in range(1, len(clean) + 1):
                if end == len(clean) or clean[end].keys() != clean[start].keys():
                    persisted += await self._insert_jobs(client, to_insert[start:end], db_columns, stats)
                    if self.hard_stop:
                        break
                    start = end
            return persisted
        outcome, payload = await self._post_jobs(client, clean, stats)
        if outcome in ("check", "duplicate", "row_error") and len(clean) > 1:
            persisted: list[dict[str, Any]] = []
            for row in to_insert:
                if str(row.get("source_id") or "") in self.stopped_sources:
                    continue  # this source is over its budget: its remaining rows are not written
                persisted += await self._insert_jobs(client, [row], db_columns, stats)
                if self.hard_stop:
                    break
            return persisted
        if outcome == "check":
            stats["rejected"].append(rejection(to_insert[0], "insert", payload, "23514"))
            return []
        if outcome == "duplicate":
            stats["duplicate_skipped"].append(rejection(to_insert[0], "insert", payload, "23505"))
            return []
        if outcome == "row_error":
            # A statement timeout cancels the statement, not the row's data, so it is that row's failed write
            # and it carries its source's budget exactly as a failed update does. Before this, one insert
            # timeout ended every later write in the shard: run 48523234284 shard 12 died on
            # "insert of digitalassetcorp-4316982009 failed: canceling statement due to statement timeout".
            source_id = str(to_insert[0].get("source_id") or "")
            if source_id in self.stopped_sources:
                return []
            self.record_row_write_error(
                source_id,
                f"Job insert timeout on {to_insert[0].get('source_job_id')}: {payload}",
                self.rows_by_source,
            )
            return []
        if outcome == "error":
            self.failed_writes += len(clean)
            self.persistence_failed = True
            self.hard_stop = True
            # Redacted reason + allowed-column key-set groups; never response text or row values.
            prefix = "" if payload.startswith("Job insert exception") else "Job insert error: "
            self.write_errors.append(f"{prefix}{payload}; {key_set_summary(clean, db_columns)}")
            return []
        stats["inserted"] += len(payload)
        stats["persisted_ids"].extend(row["id"] for row in payload)
        if len(payload) != len(clean):
            self.failed_writes += len(clean) - len(payload) or 1
            self.persistence_failed = True
            self.write_errors.append("Job insert response did not confirm every row")
            return []
        return list(to_insert)

    async def _existing_apply_urls(self, client: httpx.AsyncClient, urls: list[Any]) -> set[str]:
        """apply_urls already owned by some row (any source). A failed lookup stops writes, never guesses."""
        wanted = sorted({u for u in urls if isinstance(u, str) and u})
        found: set[str] = set()
        for k in range(0, len(wanted), 20):  # 20 URLs per GET keeps the query string bounded
            quoted = ",".join('"' + u.replace("\\", "\\\\").replace('"', '\\"') + '"' for u in wanted[k:k + 20])
            try:
                resp = await client.get(f"{self.base_url}/jobs", headers=self.headers,
                                        params={"select": "id,apply_url", "apply_url": f"in.({quoted})"})
                rows = resp.json() if resp.status_code == 200 else None
            except Exception as exc:
                self.failed_writes += 1
                self.persistence_failed = True
                self.write_errors.append(f"Jobs apply_url lookup exception: {redact_sensitive_params(str(exc))}")
                return found
            if not isinstance(rows, list):
                self.failed_writes += 1
                self.persistence_failed = True
                self.write_errors.append(f"Jobs apply_url lookup error {resp.status_code if resp.status_code != 200 else 'invalid response'}")
                return found
            found.update(str(r.get("apply_url")) for r in rows if isinstance(r, dict) and r.get("apply_url"))
        return found

    @staticmethod
    def _update_guard(ex_id: str, observed: dict[str, Any]) -> dict[str, str]:
        """Query filter that makes an update conditional on the row not having moved since the lookup.

        Two ingest runs can overlap - a long run and the next fire - and the write is `PATCH /jobs?id=eq.{id}`
        with no version column and no updated_at guard. Without this, both writers patch the same row, the
        later write wins even when it carries the older fetch, and changed-column writes from the two runs
        interleave into a row no single fetch produced.

        last_seen_at is the row's version: every update rewrites it (changed_columns_only always keeps it),
        so comparing it to the value this run read turns the write into a compare-and-swap. The loser matches
        no row and is reported as a skipped race instead of overwriting or being counted as a write error.
        """
        params = {"id": f"eq.{ex_id}"}
        observed_last_seen = observed.get("last_seen_at")
        if isinstance(observed_last_seen, str) and observed_last_seen:
            params["last_seen_at"] = f"eq.{observed_last_seen}"
        return params

    @staticmethod
    def source_write_error_budget(rows_in_source: int) -> int:
        """Failed writes one source may carry before the run counts as failed.

        One percent of that source's rows in the run, with a floor of one row so a tiny
        source is not failed by its single bad write. Per source, not per shard: a shard
        carries several sources and one bad source must not buy the others' errors.
        """
        return max(1, int(rows_in_source * 0.01))

    def record_row_write_error(self, source_id: str, message: str, rows_by_source: dict[str, int]) -> None:
        """Record one row's failed write and keep going unless that source's budget is crossed.

        Crossing the budget sets persistence_failed, which vetoes expiry (expiring rows after failed
        writes is how live jobs get retired), and stops THAT SOURCE's remaining rows. Every other source
        in the cohort keeps writing: a budget is per source, so its blast radius must be too.
        """
        self.failed_writes += 1
        source_errors = self.write_errors_by_source.setdefault(source_id, [])
        source_errors.append(message)
        rows_in_source = rows_by_source.get(source_id, 0)
        budget = self.source_write_error_budget(rows_in_source)
        if len(source_errors) > budget:
            self.persistence_failed = True
            self.stopped_sources.add(source_id)
            self.write_errors.append(
                f"Write error budget exceeded for source {source_id or '(none)'}: "
                f"{len(source_errors)} failed of {rows_in_source} rows (budget {budget}); last error: {message}"
            )
        else:
            self.tolerated_write_errors.append(f"{source_id or '(none)'}: {message}")

    async def record_description_fetch_results(self, client: httpx.AsyncClient, results: dict[tuple[str, str], str]) -> str | None:
        """Store how the request for each posting's own page ended (row 335). `results` maps (source_id, source_job_id)
        to ok, empty or failed. Returns the first error, or None.

        A pass of its own after the jobs are written: on the job row it would make an unchanged posting look changed, and
        a failure to record it must never count against a source's write budget. Only rows whose value differs are touched.
        """
        groups: dict[tuple[str, str], list[str]] = {}
        for (source_id, source_job_id), result in results.items():
            groups.setdefault((source_id, result), []).append(source_job_id)
        first_error: str | None = None
        for (source_id, result), ids in sorted(groups.items()):
            for i in range(0, len(ids), 50):
                quoted = ",".join('"' + sid.replace("\\", "\\\\").replace('"', '\\"') + '"' for sid in ids[i : i + 50])
                try:
                    resp = await client.patch(
                        f"{self.base_url}/jobs",
                        params={
                            "source_id": f"eq.{source_id}",
                            "source_job_id": f"in.({quoted})",
                            "or": f"(description_fetch_result.is.null,description_fetch_result.neq.{result})",
                        },
                        headers={**self.headers, "Prefer": "return=minimal"},
                        json={"description_fetch_result": result},
                    )
                    if resp.status_code >= 300 and first_error is None:
                        first_error = db_error_diagnostic(resp.status_code, resp.text)[1]
                except Exception as exc:
                    first_error = first_error or type(exc).__name__
        return first_error

    async def sync_jobs_set_diff(
        self,
        client: httpx.AsyncClient,
        jobs: list[dict[str, Any]],
        company_id_map: dict[str, str],
    ) -> dict[str, Any]:
        """Performs set-diff upsert on jobs in batches of 50."""
        stats: dict[str, Any] = {
            "inserted": 0,
            "updated": 0,
            "skipped_unchanged": 0,
            "failed_writes": 0,
            "persistence_failed": False,
            "write_errors": [],
            "persisted_ids": [],
            "persisted_source_keys": [],
            "rejected": [],
            "duplicate_skipped": [],
            "write_race_skipped": [],
            "statement_timeout_retries": 0,
            "salary_sanitized": [],
        }
        persisted_source_keys: set[tuple[str, str]] = set()
        inserted_keys: set[tuple[str, str]] = set()
        updated_keys: set[tuple[str, str]] = set()
        batch_size = 50
        diff_writes = diff_writes_enabled()
        stats.setdefault("diff_columns_dropped", 0)
        # Shared CHECK-constraint validator: invalid rows are reported individually, valid rows continue.
        jobs, stats["salary_sanitized"] = sanitize_salaries(jobs)
        # A posted_at ahead of the clock is not a posting time: replace it with the row's first seen (see
        # sanitize_future_posted_at). Applied here so every Python-written source passes through it once.
        jobs, stats["posted_at_sanitized"] = sanitize_future_posted_at(jobs)
        jobs, stats["rejected"] = prevalidate_jobs(jobs)
        if years_columns_enabled():
            apply_required_years(jobs)
        # Row counts per source decide each source's write-error budget (1%, floor of one row).
        rows_by_source: dict[str, int] = {}
        for job in jobs:
            source_key = str(job.get("source_id") or "")
            rows_by_source[source_key] = rows_by_source.get(source_key, 0) + 1
        self.rows_by_source = rows_by_source

        db_columns = {
            "company", "company_id", "title", "location", "country", "country_code",
            "remote", "is_remote", "remote_scope", "remote_eligibility", "job_type",
            "role_category", "top_keywords", "skills", "salary_text", "salary_min",
            "salary_max", "salary_period", "currency", "description", "apply_url", "logo_url",
            "source", "source_type", "source_id", "source_job_id", "source_url",
            "source_priority", "dedupe_hash", "verified", "canonical_domain", "posted_at",
            "last_seen_at", "expires_at", "is_active", "status",
        }
        if years_columns_enabled():
            db_columns.update(YEARS_FIELDS)
        if await self.salary_normalization_columns_exist(client):
            db_columns.update(SALARY_NORMALIZATION_FIELDS)
            for job in jobs:
                job.update(salary_normalization_columns(job))

        # Complete every identity lookup before the first job write. A later batch lookup
        # failure must not leave an earlier batch partially committed by this invocation.
        existing_by_start: dict[int, list[dict[str, Any]]] = {}
        for i in range(0, len(jobs), batch_size):
            chunk = jobs[i : i + batch_size]
            sids = [str(j["source_job_id"]) for j in chunk if j.get("source_job_id")]
            if not sids:
                existing_by_start[i] = []
                continue
            quoted_sids = ",".join(f'"{sid}"' for sid in sids)
            q_url = (
                f"{self.base_url}/jobs"
                f"?select=id,company,company_id,title,posted_at,first_seen_at,location,country,country_code,currency,remote,is_remote,remote_scope,remote_eligibility,job_type,category,role_category,status,description,logo_url,apply_url,salary_text,salary_min,salary_max,salary_period,is_active,verified,source,source_id,source_type,source_job_id,source_url,source_priority,dedupe_hash,top_keywords,skills,canonical_domain,last_seen_at{YEARS_SELECT if years_columns_enabled() else ''}"
                f"&or=(source_job_id.in.({quoted_sids}))"
            )
            try:
                get_resp = await client.get(q_url, headers=self.headers)
                rows = get_resp.json() if get_resp.status_code == 200 else None
                if not isinstance(rows, list):
                    self.failed_writes += 1
                    self.persistence_failed = True
                    self.hard_stop = True
                    self.write_errors.append(f"Jobs lookup error {get_resp.status_code if get_resp.status_code != 200 else 'invalid response'}")
                    break
                existing_by_start[i] = rows
            except Exception as exc:
                self.failed_writes += 1
                self.persistence_failed = True
                self.hard_stop = True
                self.write_errors.append(f"Jobs lookup exception: {redact_sensitive_params(str(exc))}")
                break
        if self.persistence_failed:
            stats.update({
                "failed_writes": self.failed_writes,
                "persistence_failed": True,
                "write_errors": self.write_errors,
            })
            return stats

        partitions: dict[int, tuple[list[dict[str, Any]], list[tuple[str, dict[str, Any]]], list[str]]] = {}
        for i in range(0, len(jobs), batch_size):
            chunk = jobs[i : i + batch_size]
            for j in chunk:
                slug = j.get("company_slug")
                if slug and slug in company_id_map:
                    j["company_id"] = company_id_map[slug]
            partitions[i] = partition_set_diff(chunk, existing_by_start[i])

        # Identity is the source key; apply_url is unique too. A planned insert whose apply_url another row
        # already owns, or a row of this run has been CONFIRMED inserted with, is that existing job: skip it,
        # never a second row. A URL is claimed only after a confirmed insert, so a rejected first candidate
        # never blocks the next valid one.
        existing_urls = await self._existing_apply_urls(client, [row.get("apply_url") for p in partitions.values() for row in p[0]])
        if self.persistence_failed:
            stats.update({"failed_writes": self.failed_writes, "persistence_failed": True, "write_errors": self.write_errors})
            return stats
        claimed_urls: set[str] = set()

        for i in range(0, len(jobs), batch_size):
            chunk = jobs[i : i + batch_size]
            planned_inserts, to_update, unchanged_ids = partitions[i]
            if self.stopped_sources:
                # The blast-radius rule: a source that crossed its budget keeps its own remaining rows
                # unwritten, and every other source in the cohort still writes.
                planned_inserts = [r for r in planned_inserts
                                   if str(r.get("source_id") or "") not in self.stopped_sources]
                to_update = [(eid, r) for eid, r in to_update
                             if str(r.get("source_id") or "") not in self.stopped_sources]
            existing_by_id = {str(r.get("id")): r for r in existing_by_start.get(i, []) if isinstance(r, dict) and r.get("id")}
            to_insert: list[dict[str, Any]] = []
            next_candidates: list[dict[str, Any]] = []  # same URL as an earlier row of this batch: tried after it
            batch_urls: set[str] = set()
            for row in planned_inserts:
                url = row.get("apply_url")
                if isinstance(url, str) and url and (url in existing_urls or url in claimed_urls):
                    stats["duplicate_skipped"].append(rejection(row, "prelookup", "apply_url already owned by another job"))
                    continue
                if isinstance(url, str) and url:
                    if url in batch_urls:
                        next_candidates.append(row)
                        continue
                    batch_urls.add(url)
                to_insert.append(row)

            # Unchanged jobs must still refresh last_seen_at - except the ones already stamped inside the shared
            # reuse window (22 Dec 2026). One window, scripts/config/ingest-windows.json, read by this engine and by
            # the TypeScript detail-reuse rule, so a detail is not fetched twice and a row is not stamped twice.
            # Python rewrites about 6,000 unchanged jobs on each of 11-12 runs a day; a row stamped an hour ago does
            # not need a second write, and it is still counted as persisted because the run did see it and it is
            # current.
            #
            # 24 hours against a 7-day expiry (persistence.JOB_EXPIRY_DAYS): a skipped row is stamped again by the
            # next run outside the window, so its expires_at keeps moving. Do not raise this anywhere near the
            # expiry window, or a row this engine skipped would be expired by cleanup while the source still lists it.
            if unchanged_ids:
                batch_by_id = {str(r.get("id")): r for r in existing_by_start.get(i, []) if isinstance(r, dict) and r.get("id")}
                fresh_ids = [
                    uid for uid in unchanged_ids
                    if seen_within_stamp_window((batch_by_id.get(str(uid)) or {}).get("last_seen_at"))
                ]
                if fresh_ids:
                    stats["skipped_unchanged"] += len(fresh_ids)
                    stats["persisted_ids"].extend(fresh_ids)
                    fresh_set = set(fresh_ids)
                    for j in chunk:
                        if j.get("_existing_id") in fresh_set:
                            sid = str(j.get("source_id") or "")
                            sjid = str(j.get("source_job_id") or "")
                            if sid and sjid:
                                persisted_source_keys.add((sid, sjid))
                    unchanged_ids = [uid for uid in unchanged_ids if uid not in fresh_set]
            if unchanged_ids:
                touched_at = datetime.now(timezone.utc)
                now_iso = touched_at.isoformat()
                for k in range(0, len(unchanged_ids), 50):
                    u_chunk = unchanged_ids[k : k + 50]
                    quoted_u = ",".join(f'"{uid}"' for uid in u_chunk)
                    try:
                        touch_resp = await client.patch(
                            f"{self.base_url}/jobs?id=in.({quoted_u})",
                            headers={**self.headers, "Prefer": "return=representation"},
                            # expires_at rides with the heartbeat: a row this run saw is live now, so its expiry
                            # moves forward with its freshness instead of staying frozen where it was last set.
                            json={"last_seen_at": now_iso, "expires_at": expires_at_for_fetch(touched_at)},
                        )
                        touch_rows = touch_resp.json() if touch_resp.status_code < 300 and isinstance(touch_resp.json(), list) else []
                        confirmed_ids = [row["id"] for row in touch_rows if isinstance(row, dict) and row.get("id")]
                        if touch_resp.status_code >= 300 or len(confirmed_ids) != len(u_chunk):
                            self.failed_writes += len(u_chunk)
                            self.persistence_failed = True
                            self.hard_stop = True
                            self.write_errors.append(
                                f"Touch last_seen_at error {touch_resp.status_code}" if touch_resp.status_code >= 300
                                else "Touch last_seen_at response did not confirm every row"
                            )
                        else:
                            stats["skipped_unchanged"] += len(confirmed_ids)
                            stats["persisted_ids"].extend(confirmed_ids)
                            u_set = set(confirmed_ids)
                            for j in chunk:
                                if j.get("_existing_id") in u_set:
                                    sid = str(j.get("source_id") or "")
                                    sjid = str(j.get("source_job_id") or "")
                                    if sid and sjid:
                                        persisted_source_keys.add((sid, sjid))
                    except Exception as exc:
                        self.failed_writes += len(u_chunk)
                        self.persistence_failed = True
                        self.hard_stop = True
                        self.write_errors.append(f"Touch last_seen_at exception: {redact_sensitive_params(str(exc))}")

            if self.hard_stop:
                break

            def record_inserted(rows: list[dict[str, Any]]) -> None:
                for row in rows:
                    if isinstance(row.get("apply_url"), str) and row["apply_url"]:
                        claimed_urls.add(row["apply_url"])  # claimed only once the insert is confirmed
                    sid = str(row.get("source_id") or "")
                    sjid = str(row.get("source_job_id") or "")
                    if sid and sjid:
                        persisted_source_keys.add((sid, sjid))
                        inserted_keys.add((sid, sjid))

            if to_insert:
                record_inserted(await self._insert_jobs(client, to_insert, db_columns, stats))
            # Next candidate per URL, one at a time: a duplicate once an earlier candidate owns the URL,
            # otherwise (the earlier one was rejected) it gets its own chance.
            for row in next_candidates:
                if self.hard_stop:
                    break
                if row["apply_url"] in claimed_urls:
                    stats["duplicate_skipped"].append(rejection(row, "prelookup", "apply_url already owned by another job"))
                    continue
                record_inserted(await self._insert_jobs(client, [row], db_columns, stats))

            if self.hard_stop:
                break

            for ex_id, row in to_update:
                if str(row.get("source_id") or "") in self.stopped_sources:
                    continue  # this source is over its budget: its remaining rows are not written
                clean_upd = {k: v for k, v in row.items() if k in db_columns}
                # An absent country code never overwrites a stored one (29 Dec 2026). partition_set_diff already carried
                # it before the comparison; this is the same rule on the PATCH itself, so no other route to this write
                # can send a None over a stored code.
                keep_stored_country_code(clean_upd, existing_by_id.get(str(ex_id)))
                # A row whose body this run did not fetch must not write the body columns at all (24 Dec 2026). The
                # three are derived from the description, so an empty one empties skills and top_keywords with it and
                # the stored text - data this pipeline paid a fetch for - is gone. Omitting a key leaves the stored
                # value alone; sending null or "" overwrites it. Enforced here as well as in build_normalized_job so a
                # writer that does not go through that builder cannot reintroduce the erasure.
                #
                # A SHORTER body is the same loss one size up (24 Dec 2026): a 30-character teaser replaces a 5,000
                # character body and no later fetch restores it. The stored row is read for exactly this comparison,
                # and it is the same rule the TS lane already applies.
                if not should_replace_stored_body(
                    existing_by_id.get(str(ex_id), {}).get("description"), clean_upd.get("description")
                ):
                    for _body_column in BODY_DERIVED_COLUMNS:
                        clean_upd.pop(_body_column, None)
                if diff_writes:
                    full_upd = clean_upd
                    clean_upd = changed_columns_only(full_upd, existing_by_id.get(str(ex_id), {}))
                    stats["diff_columns_dropped"] += len(full_upd) - len(clean_upd)
                observed = existing_by_id.get(str(ex_id), {})
                try:
                    upd_resp = await self._send_with_timeout_retry(
                        lambda: client.patch(
                            f"{self.base_url}/jobs",
                            params=self._update_guard(ex_id, observed),
                            headers={**self.headers, "Prefer": "return=representation"},
                            json=clean_upd,
                        ),
                        stats,
                    )
                    if upd_resp.status_code < 300:
                        try:
                            updated_rows = upd_resp.json()
                        except ValueError:
                            updated_rows = None
                        confirmed_ids = [item["id"] for item in updated_rows if isinstance(item, dict) and item.get("id")] if isinstance(updated_rows, list) else []
                        if ex_id not in confirmed_ids:
                            if isinstance(updated_rows, list) and not updated_rows:
                                # The row moved between our lookup and this write: another run owns it now.
                                # Skipped visibly, not counted as a failed write and not retried.
                                stats["write_race_skipped"].append(
                                    rejection(row, "update", "row changed since the identity lookup", "race")
                                )
                            else:
                                self.record_row_write_error(
                                    str(row.get("source_id") or ""),
                                    f"Job update response did not confirm row {ex_id}",
                                    rows_by_source,
                                )
                        else:
                            stats["updated"] += 1
                            stats["persisted_ids"].append(ex_id)
                            sid = str(row.get("source_id") or "")
                            sjid = str(row.get("source_job_id") or "")
                            if sid and sjid:
                                persisted_source_keys.add((sid, sjid))
                                updated_keys.add((sid, sjid))
                    else:
                        code, reason = db_error_diagnostic(upd_resp.status_code, upd_resp.text)
                        if code == "23514" and upd_resp.status_code == 400:  # definitive CHECK rejection of this row only
                            stats["rejected"].append(rejection(row, "update", reason, code))
                        elif is_duplicate_apply_url(upd_resp.status_code, upd_resp.text):  # another row owns the URL
                            stats["duplicate_skipped"].append(rejection(row, "update", reason, code))
                        else:
                            self.record_row_write_error(
                                str(row.get("source_id") or ""),
                                f"Job update error on {ex_id}: {reason}",
                                rows_by_source,
                            )
                except Exception as exc:
                    self.record_row_write_error(
                        str(row.get("source_id") or ""),
                        f"Job update exception on {ex_id}: {redact_sensitive_params(str(exc))}",
                        rows_by_source,
                    )

                if self.hard_stop:
                    break
            if self.hard_stop:
                break

        stats["persisted_source_keys"] = [list(k) for k in persisted_source_keys]
        stats["inserted_source_keys"] = [list(k) for k in inserted_keys]
        stats["updated_source_keys"] = [list(k) for k in updated_keys]
        stats["failed_writes"] = self.failed_writes
        stats["persistence_failed"] = self.persistence_failed
        stats["write_errors"] = self.write_errors
        stats["tolerated_write_errors"] = self.tolerated_write_errors
        stats["write_errors_by_source"] = {key: len(vals) for key, vals in self.write_errors_by_source.items()}
        stats["write_error_budget_by_source"] = {key: self.source_write_error_budget(n) for key, n in rows_by_source.items()}
        stats["stopped_sources"] = sorted(self.stopped_sources)
        stats["write_race_skipped_count"] = len(stats["write_race_skipped"])
        return stats


async def fetch_layer1_seed(
    client: httpx.AsyncClient,
    limiter: PerHostRateLimiter,
    seed: dict[str, Any],
    conditional: Any = None,
) -> Any:
    ats = (seed.get("ats") or "").lower()
    if ats == "greenhouse":
        return await fetch_greenhouse(client, limiter, seed, conditional=conditional)
    if ats == "lever":
        return await fetch_lever(client, limiter, seed, conditional=conditional)
    if ats == "ashby":
        return await fetch_ashby(client, limiter, seed, conditional=conditional)
    if ats == "smartrecruiters":
        return await fetch_smartrecruiters(client, limiter, seed)
    return []


async def run_ingestion(
    *,
    seeds_path: str | Path = DEFAULT_SEEDS_PATH,
    dry_run: bool = True,
    max_rows: int | None = None,
    no_expire: bool = True,
    allow_uncapped: bool = False,
    allow_expire: bool = False,
    max_seeds_per_layer: int | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Runs Layer 1 (Public ATS) and Layer 2 (Workday CXS, Amazon, Microsoft) ingestion."""
    if not no_expire:
        raise WriteAuthorizationError(
            "--expire is unsupported by engine.py; use python -m scripts.scraper.run_ingestion"
        )
    validate_row_cap(
        dry_run=dry_run, max_rows=max_rows, no_expire=no_expire,
        allow_uncapped=allow_uncapped, allow_expire=allow_expire,
    )
    load_dotenv_into_env()
    credentials = None if dry_run else resolve_write_credentials()  # fail closed before any fetch
    config = load_company_seeds(seeds_path)
    rl_cfg = config.get("rate_limit") or {}
    limiter = PerHostRateLimiter(
        default_rps=float(rl_cfg.get("default_rps_per_host", 4.0)),
        burst=float(rl_cfg.get("burst_per_host", 1.0)),
    )

    layer1_seeds = list(config.get("layer1_public_ats") or [])
    layer2_cfg = config.get("layer2_enterprise_json") or {}
    workday_seeds = list(layer2_cfg.get("workday_cxs") or [])

    if max_seeds_per_layer is not None:
        layer1_seeds = layer1_seeds[:max_seeds_per_layer]
        workday_seeds = workday_seeds[:max_seeds_per_layer]

    all_jobs: list[dict[str, Any]] = []
    errors: list[str] = []

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(25.0),
        follow_redirects=True,
        transport=transport,
        headers={"User-Agent": "CareerHound-HighVolumeIngest/1.0"},
    ) as client:
        tasks: list[asyncio.Task[list[dict[str, Any]]]] = []
        for s in layer1_seeds:
            tasks.append(asyncio.create_task(fetch_layer1_seed(client, limiter, s)))
        for wd in workday_seeds:
            tasks.append(asyncio.create_task(fetch_workday_cxs(client, limiter, wd, max_pages=1)))
        if "amazon" in layer2_cfg:
            tasks.append(asyncio.create_task(fetch_amazon_jobs(client, limiter, layer2_cfg["amazon"], max_pages=1)))
        if "microsoft" in layer2_cfg:
            tasks.append(asyncio.create_task(fetch_microsoft_jobs(client, limiter, layer2_cfg["microsoft"], max_pages=1)))

        results = await asyncio.gather(*tasks, return_exceptions=True)
        for res in results:
            if isinstance(res, Exception):
                errors.append(redact_sensitive_params(str(res)))
            elif isinstance(res, list):
                all_jobs.extend(res)

        fetched_count = len(all_jobs)
        all_jobs, sanitized = sanitize_salaries(all_jobs)
        all_jobs, rejected = prevalidate_jobs(all_jobs)  # before dedupe: dedupe ranks on int(source_priority)
        validated_count = len(all_jobs)
        unique_jobs = select_unique_jobs(all_jobs, None)
        all_jobs = unique_jobs if max_rows is None else unique_jobs[:max_rows]
        selected_count = len(all_jobs)
        enrichment_warnings: list[dict[str, str]] = []
        for seed in layer1_seeds:
            if (seed.get("ats") or "").lower() != "greenhouse":
                continue
            greenhouse_seed = {**seed, "token": seed.get("token") or seed.get("slug")}
            board_source_id = f"greenhouse:{greenhouse_seed['token']}"
            try:
                warnings = await enrich_greenhouse_pay_transparency(
                    client, limiter, greenhouse_seed,
                    [job for job in all_jobs if job.get("source_id") == board_source_id],
                )
                if warnings:
                    enrichment_warnings.extend(warnings)
                    withheld = {w["source_job_id"] for w in warnings}
                    all_jobs = [j for j in all_jobs if not (
                        j.get("source_id") == board_source_id and j.get("source_job_id") in withheld
                    )]
            except Exception as exc:
                errors.append(redact_sensitive_params(str(exc)))
        to_insert, to_update, unchanged = partition_set_diff(all_jobs, [])
        projected_counts = {"inserted": len(to_insert), "updated": len(to_update), "unchanged": len(unchanged)}
        db_stats: dict[str, Any] = {
            "inserted": len(to_insert),
            "updated": len(to_update),
            "skipped_unchanged": len(unchanged),
            "failed_writes": 0,
            "persistence_failed": False,
            "write_errors": [],
            "persisted_ids": [],
            "persisted_source_keys": [],
        }

        if credentials is not None and errors:
            db_stats.update({"inserted": 0, "updated": 0, "skipped_unchanged": 0})
        elif credentials is not None:
            writer = SupabaseSetDiffWriter(*credentials)
            company_map = await writer.sync_companies(client, all_jobs)
            if writer.persistence_failed:
                db_stats.update({
                    "inserted": 0,
                    "updated": 0,
                    "skipped_unchanged": 0,
                    "failed_writes": writer.failed_writes,
                    "persistence_failed": True,
                    "write_errors": list(writer.write_errors),
                })
            else:
                db_stats = await writer.sync_jobs_set_diff(client, all_jobs, company_map)

    return {
        "dry_run": dry_run,
        "fetched": fetched_count,
        "selected": selected_count,
        "skipped_by_cap": max(0, len(unique_jobs) - selected_count),
        "projected_counts": projected_counts,
        "persisted_counts": None if dry_run else {
            "inserted": db_stats["inserted"],
            "updated": db_stats["updated"],
            "unchanged": db_stats["skipped_unchanged"],
        },
        "unique_after_dedupe": db_stats["inserted"] + db_stats["updated"] + db_stats["skipped_unchanged"],
        "db": db_stats,
        "enrichment_warnings": enrichment_warnings,
        "errors": errors,
        "validated": validated_count,
        "rejected": rejected + list(db_stats.get("rejected") or []),
        "salary_sanitized_count": len(sanitized),
        "duplicate_skipped_count": len(db_stats.get("duplicate_skipped") or []),
        "sample": all_jobs[0] if all_jobs else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Career-Hound Async High-Volume Ingestion Engine")
    add_write_mode_arguments(parser)
    parser.add_argument("--limit", type=int, default=None, help="Max seeds per layer")
    args = parser.parse_args()

    try:
        dry_run = dry_run_from_args(args)
        if not args.no_expire:
            raise WriteAuthorizationError(
                "--expire is unsupported by engine.py; use python -m scripts.scraper.run_ingestion"
            )
        validate_row_cap(
            dry_run=dry_run, max_rows=args.max_rows, no_expire=args.no_expire,
            allow_uncapped=args.production, allow_expire=not args.no_expire,
        )
        summary = asyncio.run(run_ingestion(
            dry_run=dry_run, max_rows=args.max_rows, no_expire=args.no_expire,
            allow_uncapped=args.production, allow_expire=not args.no_expire,
            max_seeds_per_layer=args.limit,
        ))
    except WriteAuthorizationError as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(2)
    print(json.dumps(summary, indent=2))
    if ingestion_has_errors(summary):
        print("ingestion failed: source, persistence, or expiry errors were reported", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
