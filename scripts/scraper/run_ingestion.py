"""
Master CLI Runner for the 3-Layer High-Volume Job Ingestion Engine.

Features:
- `--source` filtering (`all`, `layer1`, `layer2`, `layer3`, `greenhouse`, `lever`,
  `ashby`, `smartrecruiters`, `workday`, `amazon`, `microsoft`, `jobspy`,
  `arbeitnow`, or a specific company slug).
- `--cohort workday|non-workday`: independent runs that partition every planned source by type (no
  overlap, no omission); unknown filters, unknown cohorts and empty selections are refused.
- Strict per-source error isolation (one failing board never crashes the batch).
- Tracks per-source completeness and failures in the run report.
- Expiry is disabled by default. Explicit --expire enables it for uncapped write runs;
  partial-coverage, incomplete, or failed boards remain vetoed.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import datetime, timedelta, timezone
import json
import os
import signal
from pathlib import Path
import sys
import time
from typing import Any, Awaitable, Callable
from urllib.parse import quote

import httpx

from .source_claims import claim_boards, claims_enabled, record_degraded, release_boards
from .engine import (
    DEFAULT_SEEDS_PATH,
    SupabaseSetDiffWriter,
    WriteAuthorizationError,
    add_write_mode_arguments,
    dry_run_from_args,
    fetch_layer1_seed,
    load_company_seeds,
    load_dotenv_into_env,
    partition_set_diff,
    resolve_write_credentials,
    select_unique_jobs,
    validate_row_cap,
    ingestion_has_errors,
)
from . import fetch_aggregators_and_india as aggregators_mod
from .fetch_aggregators_and_india import (
    fetch_arbeitnow,
    fetch_jobspy_india,
)
from . import fetchers as fetchers_mod, workday_schedule
from .ingest_report import WORKDAY_MEASURES
from .fetchers import (
    DESCRIPTION_FETCH_RESULT,
    WorkdayRateLimited,
    fetch_amazon_jobs,
    fetch_microsoft_jobs,
    fetch_workday_cxs,
    enrich_greenhouse_pay_transparency,
)
from . import conditional_state, raw_snapshots, fetch_evidence_live
from .conditional_state import BoardUnchanged, ConditionalContext
from .persistence import prevalidate_jobs, sanitize_salaries
from .rate_limiter import PerHostRateLimiter, redact_sensitive_params

PARTIAL_COVERAGE_SOURCES: frozenset[str] = frozenset({"workday", "amazon", "microsoft", "arbeitnow", "smartrecruiters", "jobspy"})
#: How many boards in a row may be refused before the Workday cohort stops for this run. Refusal is per-tenant
#: (measured 24 Dec: the first board refused 11 of 11, the second served), so a single refusal must not end the
#: run. A run of them across different tenants is what a shut-out looks like. At a 12-board cap this can cost at
#: most a few requests before the cohort gives up.
WORKDAY_STOP_AFTER_CONSECUTIVE_REFUSALS = 8
#: Cumulative terminal 429s before the Workday cohort stops: at least this many, and at least half of the boards
#: attempted. A streak alone is not the signal - one completion in the middle of a shut-out resets it to zero.
WORKDAY_MIN_CUMULATIVE_429S = 4


def evaluate_count_drop_guard(
    persisted_count: int,
    baseline_active_count: int,
    *,
    source_name: str = "all",
    min_ratio: float = 0.5,
) -> dict[str, Any]:
    """
    Per-source 50% count-drop guard before expiring old jobs.
    Blocks expiration if baseline query returned <= 0 or if persisted_count < baseline * 0.5.
    """
    if baseline_active_count <= 0:
        return {
            "allowed": False,
            "source": source_name,
            "persisted_count": persisted_count,
            "baseline_active_count": baseline_active_count,
            "reason": f"Baseline count query failed or returned no baseline for {source_name}; skipping expiration.",
        }
    ratio = persisted_count / float(baseline_active_count)
    if ratio < min_ratio:
        return {
            "allowed": False,
            "source": source_name,
            "persisted_count": persisted_count,
            "baseline_active_count": baseline_active_count,
            "ratio": round(ratio, 4),
            "reason": (
                f"50% count-drop guard triggered for {source_name}: persisted {persisted_count} vs "
                f"baseline {baseline_active_count} ({ratio:.1%} < {min_ratio:.0%}). Aborting expiration."
            ),
        }
    return {
        "allowed": True,
        "source": source_name,
        "persisted_count": persisted_count,
        "baseline_active_count": baseline_active_count,
        "ratio": round(ratio, 4),
        "reason": f"Healthy volume for {source_name} ({ratio:.1%} >= {min_ratio:.0%}); expiration allowed.",
    }


async def run_isolated_source(
    source_id: str,
    source_type: str,
    coro_factory: Callable[[], Awaitable[Any]],
    *,
    is_full_coverage: bool = True,
    conditional: ConditionalContext | None = None,
) -> dict[str, Any]:
    """Executes a single source coroutine with complete error isolation."""
    try:
        raw_result = await coro_factory()
        if isinstance(raw_result, BoardUnchanged):
            # Handled before any list coercion: an unchanged board is never an empty board. It must name this
            # board and the URL that carried validators this run, else it is a failure.
            if conditional is not None and conditional.validate_unchanged(raw_result, source_id):
                return {
                    "source": source_id, "source_type": source_type, "status": "unchanged", "completed": True,
                    "is_full_coverage": False, "unchanged": True, "fetched": 0, "jobs": [], "error": None,
                }
            return {
                "source": source_id, "source_type": source_type, "status": "failed", "completed": False,
                "is_full_coverage": False, "unchanged": False, "fetched": 0, "jobs": [],
                "error": "Unexpected unchanged result: no validators were sent for this board",
            }
        if isinstance(raw_result, tuple) and len(raw_result) == 2:
            jobs, error_msg = raw_result
        else:
            jobs, error_msg = raw_result, None

        has_error = error_msg is not None
        return {
                "source": source_id,
                "source_type": source_type,
                "status": "failed" if has_error else "ok",
                "completed": not has_error,
                "is_full_coverage": is_full_coverage and not has_error,
                "unchanged": False,
                "fetched": len(jobs) if isinstance(jobs, list) else 0,
                "jobs": jobs if isinstance(jobs, list) else [],
                "error": redact_sensitive_params(error_msg) if error_msg else None,
            }
    except Exception as exc:
        clean_err = redact_sensitive_params(str(exc))
        return {
            "source": source_id,
            "source_type": source_type,
            "status": "failed",
            "completed": False,
            "is_full_coverage": False,
            "unchanged": False,
            "fetched": 0,
            "jobs": [],
            "error": f"{type(exc).__name__}: {clean_err}",
        }


def apply_write_outcomes(
    source_reports: list[dict[str, Any]],
    failed_sources: list[dict[str, Any]],
    all_failed_sources: list[dict[str, Any]],
    db_stats: dict[str, Any],
    *,
    writes_attempted: bool,
    dry_run: bool,
) -> None:
    """Make each source's status say what happened to its rows, not just whether its fetch worked.

    A source that lost rows to a failed write must never read as "ok": the summary is what people act on.
    A source stopped by its write-error budget, or one that wrote nothing at all, is failed and is counted
    in failed_sources. A source that lost rows to a tolerated write error but still wrote the rest is
    "partial" and is deliberately NOT a failed source, because a write error inside the budget must not
    fail the cohort - that is the whole point of the budget. Rows withheld before persistence (a salary
    detail 404, a duplicate URL) are not write failures and do not relabel the source.
    """
    if dry_run or not writes_attempted:
        return
    stopped = {str(name) for name in (db_stats.get("stopped_sources") or [])}
    errors_by_source = db_stats.get("write_errors_by_source") or {}
    for src in source_reports:
        name = str(src.get("source") or "")
        lost = int(src.get("failed") or 0)
        if lost <= 0:
            continue
        written = int(src.get("inserted") or 0) + int(src.get("updated") or 0)
        fetched = int(src.get("fetched") or 0)
        if name in stopped or (fetched > 0 and lost >= fetched):
            src["status"] = "failed"
            src["completed"] = False
            entry = {
                "source": src.get("source"),
                "source_type": src.get("source_type"),
                "error": f"{lost} of {fetched} fetched rows were not written",
            }
            if not any(f.get("source") == entry["source"] for f in failed_sources):
                failed_sources.append(entry)
                all_failed_sources.append(entry)
        elif errors_by_source.get(name) and src.get("status") == "ok":
            src["status"] = "partial"


def _matches_source_filter(source_filter: set[str], *candidates: str) -> bool:
    if "all" in source_filter:
        return True
    lower_candidates = {c.lower().strip() for c in candidates if c}
    return bool(source_filter & lower_candidates)


class SourceSelectionError(ValueError):
    """Unknown, empty or contradictory source/cohort selection: refuse instead of guessing."""


# Independent execution cohorts. Membership is decided by source_type only (never by slug/alias), so the
# two cohorts partition every planned source exactly: no overlap, no omission, new sources land somewhere.
COHORTS: dict[str, Callable[[str], bool]] = {
    "workday": lambda source_type: source_type == "workday",
    "non-workday": lambda source_type: source_type != "workday",
}

# A board whose terminal error is the source's own rate limiter. It wrote nothing, but it was not a failure of the
# source or of our code: it asked for space and got a cooldown, so it is deferred rather than counted against the
# cohort. Real failures keep their own classes and still fail the run.
RATE_LIMITED_ERROR_CLASS = "rate_limited_429"


def plan_sources(config: dict[str, Any]) -> list[dict[str, Any]]:
    """Every source this seed config can schedule, with the filter aliases that select it."""
    plan: list[dict[str, Any]] = []
    for s in config.get("layer1_public_ats") or []:
        ats = str(s.get("ats") or "").lower()
        slug = str(s.get("slug") or "").lower()
        board_id = f"{ats}:{slug}"
        plan.append({"id": board_id, "type": ats, "full": ats != "smartrecruiters", "kind": "layer1",
                     "seed": s, "aliases": {"layer1", ats, slug, board_id}})
    layer2_cfg = config.get("layer2_enterprise_json") or {}
    for wd in layer2_cfg.get("workday_cxs") or []:
        slug = str(wd.get("slug") or "").lower()
        board_id = f"workday:{slug}"
        plan.append({"id": board_id, "type": "workday", "full": False, "kind": "workday",
                     "seed": wd, "aliases": {"layer2", "workday", slug, board_id}})
    for name in ("amazon", "microsoft"):
        if name in layer2_cfg:
            plan.append({"id": name, "type": name, "full": False, "kind": name,
                         "seed": layer2_cfg[name], "aliases": {"layer2", name}})
    # Source policy: JobSpy is not scheduled while every configured site is blocked, so a disabled source never
    # reports as a completed zero-row board and --source jobspy takes the unknown-selection error path.
    if any(s not in aggregators_mod.BLOCKED_JOBSPY_SITES for s in aggregators_mod.JOBSPY_SITES):
        plan.append({"id": "jobspy:india", "type": "jobspy", "full": False, "kind": "jobspy",
                     "seed": None, "aliases": {"layer3", "jobspy", "india"}})
    plan.append({"id": "arbeitnow", "type": "arbeitnow", "full": False, "kind": "arbeitnow",
                 "seed": None, "aliases": {"layer3", "arbeitnow"}})
    return plan


def normalize_source_filter(
    sources: list[str] | set[str] | tuple[str, ...] | None,
    cohort: str | None = None,
) -> set[str]:
    """
    Normalizes and validates source filter tokens.
    - None defaults to {"all"}.
    - Explicit --cohort and --source together: reject (even if source was empty/whitespace).
    - Explicit empty collection (sources=[] or set()), empty token ('', '   '), or containing
      empty comma segments (',', ',greenhouse', 'greenhouse,'): reject with SourceSelectionError.
    - Strips whitespace and lowercases valid tokens.
    """
    if cohort is not None and sources is not None:
        raise SourceSelectionError("--cohort cannot be combined with --source")

    if sources is None:
        return {"all"}

    if len(sources) == 0:
        raise SourceSelectionError("explicit empty source filter supplied; omit --source for default all")

    tokens: set[str] = set()
    for item in sources:
        if not isinstance(item, str):
            item = str(item)
        if not item.strip():
            raise SourceSelectionError("empty or whitespace source filter token is invalid")
        segments = item.split(",")
        for seg in segments:
            stripped = seg.strip()
            if not stripped:
                raise SourceSelectionError(f"source filter contains empty comma segment: {item!r}")
            tokens.add(stripped.lower())

    if not tokens:
        raise SourceSelectionError("source filter resulted in an empty selection")

    return tokens


def select_sources(plan: list[dict[str, Any]], source_filter: set[str], cohort: str | None) -> list[dict[str, Any]]:
    """Validated, deterministic selection. Unknown tokens, unknown cohorts and empty results are errors."""
    known = {"all"}.union(*(p["aliases"] for p in plan)) if plan else {"all"}
    unknown = sorted(source_filter - known)
    if unknown:
        raise SourceSelectionError(f"unknown source filter(s): {', '.join(unknown)}")
    if cohort is not None:
        if cohort not in COHORTS:
            raise SourceSelectionError(f"unknown cohort {cohort!r}; expected one of: {', '.join(sorted(COHORTS))}")
        if source_filter != {"all"}:
            raise SourceSelectionError("--cohort cannot be combined with --source")
    selected = [
        p for p in plan
        if ("all" in source_filter or source_filter & p["aliases"])
        and (cohort is None or COHORTS[cohort](p["type"]))
    ]
    if not selected:
        raise SourceSelectionError("source selection is empty; refusing a run that would cover nothing")
    return selected


#: The two verdicts that prove a board's read this cycle: every page answered and the totals agree, or the provider
#: returns its whole listing in one response and the count matches. Every other reason - capped, total_unknown,
#: total_mismatch, page_gap, page_error, empty_without_reported_total, no_pages - is unproven for this cycle.
PROVEN_READ_REASONS = frozenset({"all_pages_ok_total_matches", "single_response_source"})

# The bucket this lane's expiry writes into jobs.expiry_reason (29 Dec 2026).
#
# The column holds a closed vocabulary - unseen | max-age | expires_at (src/lib/jobs/expiryReason.ts) - and a CHECK
# constraint is staged to enforce it. This lane used to write `python_expire:<verdict>`, which is the verdict's own
# name and not a bucket: the verdict says how the read was proven ("all_pages_ok_total_matches"), not which rule took
# the row. The rule here is the unseen rule by definition - every active row on this board older than the stale window
# is expired because a read proven complete did not list it - so the bucket is `unseen`, and the verdict travels in
# the run's expiry report instead, where this sweep already records why it acted.
#
# Not a LIKE pattern on the constraint: a column with a CHECK has a closed vocabulary or it has nothing, and a pattern
# admitting a writer's private prefix documents that writer instead of the domain.
PYTHON_EXPIRY_BUCKET = "unseen"


def expiry_read_gate(board_info: dict[str, Any]) -> tuple[bool, str]:
    """Whether this board's read is proven complete enough to expire its unseen rows on (22 Dec).

    Expiry here is age-based: it marks every active row older than ``expire_stale_hours`` expired for one board, and
    it never asks whether that posting was in this cycle's listing. What makes the question fair is whether the
    listing was read in full, so a board whose read is not proven complete expires nothing.

    A missing verdict counts as not proven: leaving rows alone for one cycle is the safe direction; expiring them on
    a read nobody checked is not.
    """
    verdict = (board_info or {}).get("completeness") or {}
    reason = str(verdict.get("reason") or "no_completeness_verdict")
    return (verdict.get("complete") is True and reason in PROVEN_READ_REASONS), reason


async def jobs_expiry_column_supported(client: httpx.AsyncClient, writer: Any, column: str) -> bool:
    """Whether the jobs table has one audit column (22 Dec for expiry_reason, 27 Dec for expired_at).

    Expiry must not fail because a column is missing: the PATCH that carries the stamp is the same one that expires
    the rows, so a rejected column would silently stop expiry rather than record it. One probe per run per column, and
    anything but a clean 200 is a no.

    THE GAP (29 Dec 2026): this asks whether the column EXISTS, not what it ACCEPTS. `expiry_reason` holds a closed
    vocabulary and a CHECK constraint is staged to enforce it, so a writer that starts sending a new value passes this
    probe and then fails the PATCH with 23514 - the whole expiry stops, on the run that first has rows to expire.
    That is what happened to `python_expire:<verdict>`. A writer adding a value to this column must change the
    constraint and the vocabulary in src/lib/jobs/expiryReason.ts first, and this probe cannot tell it so.
    """
    try:
        resp = await client.get(
            f"{writer.base_url}/jobs",
            params={"select": column, "limit": "1"},
            headers=writer.headers,
        )
        return resp.status_code == 200
    except Exception:
        return False


def description_fetch_counts(jobs: list[dict[str, Any]]) -> dict[str, int] | None:
    """How a source's requests for postings' own pages ended; None when it made none (not asked is not zero failures)."""
    results = [job[DESCRIPTION_FETCH_RESULT] for job in jobs if job.get(DESCRIPTION_FETCH_RESULT)]
    return {name: results.count(name) for name in ("ok", "empty", "failed")} if results else None


async def jobs_expiry_reason_supported(client: httpx.AsyncClient, writer: Any) -> bool:
    """Whether the jobs table has `expiry_reason`."""
    return await jobs_expiry_column_supported(client, writer, "expiry_reason")


async def jobs_expired_at_supported(client: httpx.AsyncClient, writer: Any) -> bool:
    """Whether the jobs table has `expired_at` (27 Dec 2026, migration 20261225c).

    The python lane stamped the reason and never the instant, so a row it expired could say which rule took it but not
    when - and the ingest's own board sweep stamped neither. A cohort audit needs both from every path.
    """
    return await jobs_expiry_column_supported(client, writer, "expired_at")


async def run_master_ingestion(
    *,
    sources: list[str] | None = None,
    seeds_path: str | Path = DEFAULT_SEEDS_PATH,
    dry_run: bool = True,
    max_rows: int | None = None,
    no_expire: bool = True,
    allow_uncapped: bool = False,
    allow_expire: bool = False,
    baseline_active_count: int = 0,
    expire_stale_hours: int = 72,
    transport: httpx.AsyncBaseTransport | None = None,
    jobspy_scrape_fn: Callable[..., Any] | None = None,
    cohort: str | None = None,
) -> dict[str, Any]:
    """
    Runs selected ingestion layers/sources with per-source error isolation,
    safe set-diff upserts; expiry requires an explicit opt-in on an uncapped write.
    """
    validate_row_cap(
        dry_run=dry_run, max_rows=max_rows, no_expire=no_expire,
        allow_uncapped=allow_uncapped, allow_expire=allow_expire,
    )
    load_dotenv_into_env()
    credentials = None if dry_run else resolve_write_credentials()  # fail closed before any fetch
    source_filter = normalize_source_filter(sources, cohort)

    config = load_company_seeds(seeds_path)
    rl_cfg = config.get("rate_limit") or {}
    limiter = PerHostRateLimiter(
        default_rps=float(rl_cfg.get("default_rps_per_host", 4.0)),
        burst=float(rl_cfg.get("burst_per_host", 1.0)),
    )

    layer1_seeds = list(config.get("layer1_public_ats") or [])
    plan = plan_sources(config)
    known = {"all"}.union(*(p["aliases"] for p in plan)) if plan else {"all"}
    unknown = sorted(source_filter - known)
    if unknown:
        raise SourceSelectionError(f"unknown source filter(s): {', '.join(unknown)}")
    selected_plan = select_sources(plan, source_filter, cohort)
    started_at = datetime.now(timezone.utc).isoformat()

    # Conditional fetch is OFF unless CONDITIONAL_FETCH_ATS names Layer 1 ATS types. Missing/corrupt state = full fetch.
    cond_path = os.environ.get("CONDITIONAL_STATE_PATH") or None
    cond_ats = {a.strip().lower() for a in os.environ.get("CONDITIONAL_FETCH_ATS", "").split(",") if a.strip()}
    cond_ctx: ConditionalContext | None = None
    if cond_ats:
        cond_boards, cond_status = conditional_state.load_state(cond_path)
        cond_ctx = ConditionalContext(cond_boards, cond_status, datetime.now(timezone.utc), cond_ats)

    # Row 25: raw snapshot capture. Flag off, dry run or no credentials -> {} and the client is built as before.
    snap_cfg = raw_snapshots.snapshot_config()
    snap_hooks = raw_snapshots.client_hooks(snap_cfg, dry_run=dry_run, has_credentials=credentials is not None)
    snapshot_results: list[dict[str, Any]] = []

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(25.0),
        follow_redirects=True,
        transport=transport,
        headers={"User-Agent": "CareerHound-HighVolumeIngest/1.0"},
        **snap_hooks,
    ) as client:
        async def snap_writer(key: str, item: dict[str, Any]) -> dict[str, Any]:
            return await raw_snapshots.write_snapshot(
                client, credentials[0], credentials[1], source_key=key, source_url=item["url"],
                content_type=item["content_type"], fetched_at=item["fetched_at"], body=item["body"], cfg=snap_cfg)

        def snap(sid: str, f: Callable[[], Awaitable[Any]]) -> Callable[[], Awaitable[Any]]:
            return raw_snapshots.with_capture(sid, f, snap_writer, snapshot_results) if snap_hooks else f

        # Row 78: fetch evidence. Started times are collected at fetch time; emission happens after
        # successful persistence, routed through the writer (writer.record_fetch_evidence), so dry runs,
        # credential-less runs, mocked-writer runs and failed-persistence runs never POST the RPC.
        # An unchanged board is not a fetch and is never emitted.
        fetch_started_at: dict[str, datetime] = {}

        def note_source_fetch(rep: dict[str, Any], started_at: datetime) -> None:
            if dry_run or credentials is None or rep.get("unchanged"):
                return
            fetch_started_at[rep["source"]] = started_at

        def factory(p: dict[str, Any]) -> Callable[[], Awaitable[Any]]:
            kind, seed = p["kind"], p["seed"]
            if kind == "layer1":
                view = cond_ctx.view(p["id"]) if cond_ctx is not None and cond_ctx.enabled_for(p["type"]) else None
                if view is None:
                    return lambda: fetch_layer1_seed(client, limiter, seed)
                return lambda: fetch_layer1_seed(client, limiter, seed, conditional=view)
            if kind == "workday":  # partial coverage, max_pages=1
                return lambda: fetch_workday_cxs(client, limiter, seed, max_pages=1)
            if kind == "amazon":
                return lambda: fetch_amazon_jobs(client, limiter, seed, max_pages=1)
            if kind == "microsoft":
                return lambda: fetch_microsoft_jobs(client, limiter, seed, max_pages=1)
            if kind == "jobspy":
                return lambda: fetch_jobspy_india()
            if kind == "arbeitnow":
                return lambda: fetch_arbeitnow(client, limiter, max_pages=1)
            raise SourceSelectionError(f"no fetcher for source kind {kind!r}")

        # Workday: persistent per-board cooldown + fair rotation; boards run one at a time inside a run budget.
        wd_plan = {p["id"]: p for p in selected_plan if p["type"] == "workday"}
        wd_lim = workday_schedule.limits()
        wd_state_path = os.environ.get("WORKDAY_STATE_PATH") or None
        wd_boards, wd_state_status = workday_schedule.load_state(wd_state_path) if wd_plan else ({}, "unused")
        wd_chosen, wd_deferred = (
            workday_schedule.plan_boards(list(wd_plan), wd_boards, wd_state_status, datetime.now(timezone.utc), wd_lim)
            if wd_plan else ([], [])
        )

        wd_stopped: dict[str, Any] | None = None

        async def run_workday_boards() -> list[dict[str, Any]]:
            nonlocal wd_stopped
            completed_in_run = 0
            consecutive_refusals = 0
            cumulative_429s = 0
            reports: list[dict[str, Any]] = []
            started = time.monotonic()
            per_board_worst = fetchers_mod.get_workday_tenant_spacing_seconds() + fetchers_mod.WORKDAY_MAX_BACKOFF_PER_PAGE_SECONDS
            for i, sid in enumerate(wd_chosen):
                if time.monotonic() - started + per_board_worst > wd_lim["run_budget_seconds"]:
                    wd_deferred.extend({"source": rest, "reason": "run budget", "next_eligible_at": None} for rest in wd_chosen[i:])
                    break
                seen: dict[str, Any] = {}
                metrics = fetchers_mod.new_workday_metrics()

                resume_at = workday_schedule.board_offset(wd_boards, sid)

                async def fetch(seed: dict[str, Any] = wd_plan[sid]["seed"], seen: dict[str, Any] = seen,
                                metrics: dict[str, Any] = metrics, start: int = resume_at) -> Any:
                    t0 = time.monotonic()
                    try:
                        return await fetch_workday_cxs(client, limiter, seed, max_pages=wd_lim["max_pages"],
                                                       metrics=metrics, start_offset=start)
                    except WorkdayRateLimited as exc:
                        seen["retry_after"] = exc.retry_after
                        raise
                    finally:  # wall time, not latency: tenant-start spacing, polite delay, tenant cooldown wait,
                        # per-tenant spacing, limiter wait and retry sleeps are all included, plus transport
                        metrics["elapsed_seconds"] = round(time.monotonic() - t0, 3)

                wd_started = datetime.now(timezone.utc)
                rep = await run_isolated_source(sid, "workday", snap(sid, fetch), is_full_coverage=False)
                note_source_fetch(rep, wd_started)
                rep["measures"] = {k: metrics[k] for k in WORKDAY_MEASURES if k in metrics}
                rep["measures"]["retry_after_seconds_seen"] = metrics["retry_after_seconds_seen"] or None
                # A board stopped by the page cap wrote what it fetched and left the rest unseen. It is not a
                # failure (nothing went wrong) and it is not a completion either, so it carries its own state.
                rep["truncated"] = bool(metrics.get("truncated"))
                rep["truncated_reason"] = metrics.get("truncated_reason")
                rep["truncated_source_total"] = metrics.get("source_total")
                if rep["completed"]:  # a recovered 429/5xx is a completed board: no terminal cause
                    rep["measures"].update(trigger_status=None, error_class=None)
                elif rep["measures"]["error_class"] is None:
                    rep["measures"]["error_class"] = "other"
                if dry_run:
                    pass  # dry runs never change the durable cooldown/rotation state
                elif rep["completed"]:
                    workday_schedule.note_attempt(wd_boards, sid, datetime.now(timezone.utc))  # completion only once persisted
                    # The offset advances only now: the pages behind it were fetched AND confirmed persisted.
                    # A 429 or a failed write leaves the offset where the last written page ended, so the next
                    # run resumes there instead of skipping the postings in between.
                    workday_schedule.record_progress(
                        wd_boards, sid,
                        next_offset=int(metrics.get("next_offset") or resume_at),
                        complete=bool(metrics.get("pagination_complete")),
                        total=metrics.get("source_total"),
                    )
                else:
                    workday_schedule.record_attempt(
                        wd_boards, sid, datetime.now(timezone.utc), wd_lim, ok=False,
                        reason="rate_limited" if "retry_after" in seen else (rep["error"] or "failed")[:80],
                        retry_after=seen.get("retry_after"),
                    )
                reports.append(rep)
                if rep["completed"]:
                    completed_in_run += 1
                consecutive_refusals = 0 if rep["completed"] else consecutive_refusals + 1
                # Stop the cohort only when the refusals stop looking per-tenant and start looking like the run
                # itself being shut out. The positional theory this replaced ("boards 1-2 complete, the 3rd is
                # refused in two of three fires", 23 Dec) was contradicted on 24 Dec (run 51682022379):
                # freseniusmedicalcare was refused 11 of 11 requests as the FIRST board, ensemblehp was served 200s
                # as the SECOND, galderma was refused 11 of 11 as the THIRD. Refusal is per-tenant, not positional,
                # so one refusal says nothing about the next board - and a run of them across different tenants is
                # what a shut-out looks like.
                #
                # Consecutive refusals alone are not enough either (28 Dec, run 52240557983): 8 of 12 boards were
                # refused and the guard never fired, because `devoted` completed in the middle and reset the streak
                # to zero. One board slipping through in twelve is not the wall lifting. So the streak rule stays
                # and a cumulative one is added: at least WORKDAY_MIN_CUMULATIVE_429S terminal 429s, and they are at
                # least half of the boards attempted. On a replay of run 52240557983 that stops after 8 attempts
                # with its 4 completions kept; run 52220955923 stops at 7 instead of 12. The safety the original
                # rule protected - not hammering an IP that is being refused - is kept, and reached sooner.
                if not rep["completed"] and rep["measures"]["error_class"] == "rate_limited_429":
                    cumulative_429s += 1
                cumulative_wall = (
                    cumulative_429s >= WORKDAY_MIN_CUMULATIVE_429S
                    and 2 * cumulative_429s >= len(reports)
                )
                if cumulative_wall or consecutive_refusals >= WORKDAY_STOP_AFTER_CONSECUTIVE_REFUSALS:
                    wd_stopped = {
                        "after": sid,
                        "deferred": len(wd_chosen) - i - 1,
                        "reason": "cumulative_429s" if cumulative_wall else "consecutive_incomplete",
                        "attempted": len(reports),
                        "completed": completed_in_run,
                        "terminal_429s": cumulative_429s,
                        "consecutive_incomplete": consecutive_refusals,
                    }
                    wd_deferred.extend(workday_schedule.rate_limited_stop(wd_chosen[i + 1:]))
                    break
            if not dry_run:
                workday_schedule.save_state(wd_state_path, wd_boards)  # failures/cooldowns persist even if writes fail later
            return reports

        # Row 78: wrap each source run so its fetch start time is recorded for post-persistence
        # evidence emission (the pinned run_isolated_source call shape is unchanged).
        async def run_general_source(p: dict[str, Any]) -> dict[str, Any]:
            started = datetime.now(timezone.utc)
            rep = await run_isolated_source(p["id"], p["type"], snap(p["id"], factory(p)), is_full_coverage=p["full"], conditional=cond_ctx)
            note_source_fetch(rep, started)
            return rep

        # Cross-lane board claims (24 Dec 2026). The TypeScript lane and this one fetch overlapping boards with
        # different normalisations and neither knew what the other was doing: on 24 Dec this lane rewrote all 350 rows
        # of greenhouse:airbnb and greenhouse:figma minutes after that lane had written them, while its own previous
        # runs updated 0 rows on both. Claim the boards this cohort is about to fetch and skip the ones a live run of
        # either lane holds. Off unless the flag is on, and fail-open: a claim table that stops the crawl would be
        # worse than a collision.
        claim_run_id: str | None = None
        claimed_ids: list[str] = []
        if claims_enabled() and credentials is not None:
            claim_run_id = f"python-{os.environ.get('GITHUB_RUN_ID', 'local')}-{cohort or 'all'}"
            wanted = [p["id"] for p in selected_plan]
            async with httpx.AsyncClient(timeout=30) as claim_client:
                claimed, claim_degraded = await claim_boards(
                    claim_client, credentials[0], credentials[1], wanted, claim_run_id
                )
            if claim_degraded and credentials is not None:
                async with httpx.AsyncClient(timeout=30) as degraded_client:
                    recorded = await record_degraded(
                        degraded_client,
                        credentials[0],
                        credentials[1],
                        claim_run_id,
                        len(wanted),
                        "claim function unavailable or answered unusably",
                    )
                print(
                    f"   \U0001F512 [Source Claims] degraded; "
                    f"{'cron_run_logs row written' if recorded else 'cron_run_logs row NOT written'}"
                )
            held = 0 if claim_degraded else len(wanted) - len(claimed)
            if held or claim_degraded:
                print(
                    f"   \U0001F512 [Source Claims] {len(claimed)}/{len(wanted)} board(s) claimed, {held} held by the "
                    f"other lane{' (DEGRADED: proceeding unclaimed)' if claim_degraded else ''}"
                )
            claimed_ids = sorted(claimed)
            selected_plan = [p for p in selected_plan if p["id"] in claimed]

        other_tasks = [
            asyncio.create_task(run_general_source(p))
            for p in selected_plan if p["type"] != "workday"
        ]
        other_reports, workday_reports = await asyncio.gather(asyncio.gather(*other_tasks), run_workday_boards())
        task_reports = [*other_reports, *workday_reports]

        # Release what this run held and record the visit for the cadence rule that comes later. A run that dies
        # before this point leaves claims that expire with the run's own lifetime, which is why the TTL is the job
        # timeout rather than a few minutes.
        if claim_run_id and claimed_ids:
            async with httpx.AsyncClient(timeout=30) as claim_client:
                released = await release_boards(claim_client, credentials[0], credentials[1], claimed_ids, claim_run_id)
            print(f"   \U0001F513 [Source Claims] released {released} board(s)")

        all_jobs: list[dict[str, Any]] = []
        source_reports: list[dict[str, Any]] = []
        failed_sources: list[dict[str, str]] = []
        board_status_map: dict[str, dict[str, Any]] = {}

        for rep in task_reports:
            bsid = rep["source"]
            st = rep["source_type"]
            if rep["completed"] or st != "workday":  # a failed Workday board contributes nothing
                all_jobs.extend(rep["jobs"])
            source_reports.append(
                {
                    "source": bsid,
                    "source_id": bsid,
                    "source_type": st,
                    "status": rep["status"],
                    "completed": rep["completed"],
                    "is_full_coverage": rep["is_full_coverage"],
                    "fetched": rep["fetched"],
                    "error": rep["error"],
                    "unchanged": rep.get("unchanged", False),
                    "truncated": bool(rep.get("truncated")),
                    "description_requests": description_fetch_counts(rep["jobs"]),
                }
            )
            if not rep["completed"] or rep["status"] == "failed":
                failed_sources.append({
                    "source": bsid,
                    "source_type": st,
                    "error": rep["error"] or "Board incomplete or failed",
                    "error_class": (rep.get("measures") or {}).get("error_class"),
                })

            board_status_map[bsid] = {
                "source_id": bsid,
                "source_type": st,
                "completed": rep["completed"],
                "is_full_coverage": rep["is_full_coverage"],
                "error": rep["error"],
                "fetched_jobs": rep["jobs"],
                "unchanged": rep.get("unchanged", False),
                # Whether this cycle's read is PROVEN complete, from the same verdict the evidence row records
                # (22 Dec). `completed` only means the fetch did not throw; a board that answered with a short
                # listing counts as completed, and expiring on it would mark live jobs dead on the strength of a
                # read nobody proved.
                "completeness": fetch_evidence_live.board_completeness(rep),
            }

        fetched_count = len(all_jobs)
        all_jobs, sanitized = sanitize_salaries(all_jobs)  # NaN/inf salary -> null salary, job kept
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
                    if board_source_id in board_status_map:
                        board_status_map[board_source_id].update({
                            "completed": False, "error": "Pay detail 404: rows withheld; expiry unsafe",
                        })
            except Exception as exc:
                error = redact_sensitive_params(str(exc))
                failed_sources.append({"source": board_source_id, "error": error})
                for source_report in source_reports:
                    if source_report["source_id"] == board_source_id:
                        source_report.update({"status": "failed", "completed": False, "error": error})
                if board_source_id in board_status_map:
                    board_status_map[board_source_id].update({"completed": False, "error": error})
        to_insert, to_update, unchanged = partition_set_diff(all_jobs, [])
        projected_counts = {"inserted": len(to_insert), "updated": len(to_update), "unchanged": len(unchanged)}
        db_stats: dict[str, Any] = {
            "inserted": len(to_insert),
            "updated": len(to_update),
            "skipped_unchanged": len(unchanged),
            "expired": 0,
            "failed_writes": 0,
            "persistence_failed": False,
            "write_errors": [],
            "persisted_ids": [],
        }

        # The non-Workday guard is unchanged: any failed non-Workday source withholds every write. A failed
        # Workday board only withholds itself (its rows were never added); completed boards still write.
        # A throttled Workday board is deferred to its persisted cooldown, not failed. The cohort keeps its result
        # from the boards it could reach; a run that reached none of them and wrote nothing still exits 3 (noop).
        all_failed_sources = list(failed_sources)
        rate_limited_sources = [f for f in failed_sources if f.get("error_class") == RATE_LIMITED_ERROR_CLASS]
        failed_sources = [f for f in failed_sources if f.get("error_class") != RATE_LIMITED_ERROR_CLASS]

        blocking_failures = [f for f in failed_sources if f.get("source_type") != "workday"]
        # A cohort where every attempted board was throttled has nothing to sync or expire: no writer is built.
        deferred_only = bool(rate_limited_sources) and not all_jobs
        writes_attempted = (credentials is not None and not blocking_failures and not deferred_only
                            and bool(all_jobs or not failed_sources))
        if not writes_attempted:
            db_stats.update({"inserted": 0, "updated": 0, "skipped_unchanged": 0})
        else:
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
                sync_res = await writer.sync_jobs_set_diff(client, all_jobs, company_map)
                db_stats.update(sync_res)
                description_results = {
                    (str(job["source_id"]), str(job["source_job_id"])): job[DESCRIPTION_FETCH_RESULT]
                    for job in all_jobs if job.get(DESCRIPTION_FETCH_RESULT)
                }
                # Migration 20270101m (row 335). Without the column the results are in the run report and nowhere else.
                # Best-effort, like the evidence below: a record of the fetch must never break the ingestion.
                try:
                    if description_results and await jobs_expiry_column_supported(client, writer, "description_fetch_result"):
                        result_error = await writer.record_description_fetch_results(client, description_results)
                        if result_error:
                            print(f"   description_fetch_result not recorded for every row: {result_error}")
                except Exception as exc:
                    print(f"   description_fetch_result not recorded: {type(exc).__name__}")
                # Row 78: evidence follows successful persistence; a failed write emits nothing.
                if not db_stats.get("persistence_failed"):
                    evidence_finished = datetime.now(timezone.utc)
                    for rep in task_reports:
                        rep_started_at = fetch_started_at.get(rep["source"])
                        if rep_started_at is None:
                            continue
                        try:
                            await writer.record_fetch_evidence(client, rep, rep_started_at, evidence_finished)
                        except Exception:
                            pass  # evidence is best-effort; never break ingestion

        # Expiration safety checks:
        # 1. Any persistence failure vetos expiry completely.
        # 2. Expiry is scoped strictly per board (source_id), never whole-vendor.
        # 3. With --source, only scheduled boards are in board_status_map; unscheduled boards are never touched.
        # 4. Workday, Amazon, Microsoft, Arbeitnow, SmartRecruiters are partial coverage -> never expire.
        # 5. Incomplete or failed boards -> skip expiry for that board.
        # 6. Baseline query failure / null -> skip expiry for that board (never treat as 0).
        # 7. Per-board 50% drop guard -> skip if persisted < baseline * 0.5.
        expiry_vetoed = db_stats.get("persistence_failed", False)
        expiry_reports: list[dict[str, Any]] = []
        rejected += list(db_stats.get("rejected") or [])
        duplicates = list(db_stats.get("duplicate_skipped") or [])
        # A skipped race is a write another run landed first. The row IS persisted, by that run, so it is
        # deliberately NOT added to unpersisted_keys below: marking the board as error would be a false alarm
        # and would block its expiry. It is reported on its own so "no races" stays distinguishable from
        # "races nobody counted".
        races = list(db_stats.get("write_race_skipped") or [])
        row_key = lambda j: f"{j.get('source_id') or j.get('source_type') or '?'}/{j.get('source_job_id') or '?'}"[:160]
        # A board with any rejected or duplicate-skipped (unpersisted) row is not fully persisted: never
        # expire on its behalf (its live job may sit on another row). Mapped through the board's own rows.
        unpersisted_keys = {r["source_key"] for r in rejected} | {d["source_key"] for d in duplicates}
        for rep in task_reports:
            status = board_status_map.get(rep["source"])
            if status and not status["error"] and any(row_key(j) in unpersisted_keys for j in rep["jobs"]):
                status["error"] = "rows rejected or duplicate-skipped before persistence"

        if credentials is not None and not no_expire and not expiry_vetoed:
            writer = SupabaseSetDiffWriter(*credentials)
            cutoff = (datetime.now(timezone.utc) - timedelta(hours=expire_stale_hours)).isoformat()
            # Probed lazily, on the first board that is actually about to expire: a run where nothing is eligible
            # (a cohort of partial-coverage boards, say) must make no request at all, and it used to make none.
            expiry_reason_supported: bool | None = None
            expired_at_supported: bool | None = None
            persisted_keys = set(tuple(k) for k in db_stats.get("persisted_source_keys") or [])

            for bsid, b_info in board_status_map.items():
                st = b_info["source_type"]

                if b_info.get("unchanged"):  # 304: no listing was seen, so nothing can be judged stale
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "skipped_unchanged",
                        "reason": f"Board {bsid} returned 304 Not Modified; expiry skipped.",
                    })
                    continue

                if not b_info["completed"] or b_info["error"]:
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "skipped_incomplete_source",
                        "reason": f"Board {bsid} had errors or incomplete fetch ({b_info['error']}).",
                    })
                    continue

                if not b_info["is_full_coverage"] or st in PARTIAL_COVERAGE_SOURCES or bsid in PARTIAL_COVERAGE_SOURCES:
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "skipped_partial_coverage",
                        "reason": f"Board {bsid} is partial coverage; stale expiry is disabled.",
                    })
                    continue

                # The read itself has to be proven complete for this cycle before any row is expired on it
                # (22 Dec). The guards above are blast-radius limits; this one is the read-acceptance question.
                read_proven, verdict_reason = expiry_read_gate(b_info)
                if not read_proven:
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "skipped_unproven_read",
                        "reason": f"Board {bsid} read was not proven complete this cycle ({verdict_reason}); nothing expired.",
                    })
                    continue

                # Query baseline count for this exact board (source_id)
                try:
                    cnt_resp = await client.get(
                        f"{writer.base_url}/jobs",
                        params={
                            "select": "id",
                            "is_active": "eq.true",
                            "source_id": f"eq.{bsid}",
                            "limit": "1",
                        },
                        headers={**writer.headers, "Prefer": "count=exact"},
                    )
                    content_range = cnt_resp.headers.get("content-range") or ""
                    if cnt_resp.status_code == 200 and "/" in content_range and content_range.split("/")[-1].isdigit():
                        board_baseline = int(content_range.split("/")[-1])
                    else:
                        board_baseline = None
                except Exception as exc:
                    board_baseline = None

                if board_baseline is None or board_baseline <= 0:
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "skipped_no_baseline",
                        "reason": f"Baseline query failed or returned no baseline for {bsid}; skipping expiration.",
                    })
                    continue

                # Count only DISTINCT confirmed persisted (source_id, source_job_id) keys for this board.
                # Zero persisted keys means 0, never fall back to raw fetch length.
                board_persisted_keys = {
                    (str(j.get("source_id") or ""), str(j.get("source_job_id") or ""))
                    for j in b_info["fetched_jobs"]
                    if str(j.get("source_id") or "") == bsid
                    and (str(j.get("source_id") or ""), str(j.get("source_job_id") or "")) in persisted_keys
                }
                persisted_board_count = len(board_persisted_keys)

                guard = evaluate_count_drop_guard(persisted_board_count, board_baseline, source_name=bsid, min_ratio=0.5)

                if not guard["allowed"]:
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "skipped_drop_guard",
                        "guard": guard,
                    })
                    continue

                # Run safe per-board stale job expiration
                if expiry_reason_supported is None:
                    expiry_reason_supported = await jobs_expiry_reason_supported(client, writer)
                if expired_at_supported is None:
                    expired_at_supported = await jobs_expired_at_supported(client, writer)
                expiry_payload: dict[str, Any] = {"is_active": False, "status": "expired"}
                if expiry_reason_supported:
                    # Why this row died, on the row (22 Dec). Written only when the probe above confirms the column,
                    # so a database without it still expires instead of failing the PATCH.
                    expiry_payload["expiry_reason"] = PYTHON_EXPIRY_BUCKET
                if expired_at_supported:
                    # When it died, beside why (27 Dec). The same probe rule: a database without the column still
                    # expires rather than failing the PATCH.
                    expiry_payload["expired_at"] = datetime.now(timezone.utc).isoformat()
                try:
                    exp_resp = await client.patch(
                        f"{writer.base_url}/jobs",
                        params={
                            "is_active": "eq.true",
                            "source_id": f"eq.{bsid}",
                            "last_seen_at": f"lt.{cutoff}",
                        },
                        headers={**writer.headers, "Prefer": "return=representation"},
                        json=expiry_payload,
                    )
                    if exp_resp.status_code >= 300:
                        raise RuntimeError(f"HTTP {exp_resp.status_code}: {exp_resp.text}")
                    response_rows = exp_resp.json()
                    if not isinstance(response_rows, list) or any(not isinstance(row, dict) for row in response_rows):
                        raise ValueError("invalid expiry response: expected a JSON array of job rows")
                    exp_count = len(response_rows)
                    db_stats["expired"] += exp_count
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": exp_count,
                        "status": "completed",
                        # The verdict detail lives here, not in expiry_reason: the column carries the bucket, this row
                        # carries how the read was proven (29 Dec 2026).
                        "read_verdict": verdict_reason,
                    })
                except Exception as exc:
                    expiry_reports.append({
                        "source_id": bsid,
                        "source_type": st,
                        "expired": 0,
                        "status": "failed",
                        "error": redact_sensitive_params(str(exc)),
                    })

        # Per-source confirmed counts (by exact source identity, never inferred from fetched rows).
        key_sets = {name: {tuple(k) for k in db_stats.get(name) or []}
                    for name in ("inserted_source_keys", "updated_source_keys", "persisted_source_keys")}
        rejected_keys = {r["source_key"] for r in rejected}
        duplicate_keys = {d["source_key"] for d in duplicates}
        race_keys = {r["source_key"] for r in races}
        sanitized_keys = {s["source_key"] for s in sanitized}
        expired_by_source = {e.get("source_id"): int(e.get("expired") or 0) for e in expiry_reports}
        now_dt = datetime.now(timezone.utc)
        wd_persisted = 0
        # Conditional-fetch veto: identity duplicates among the ORIGINAL fetched rows (before any set or collapse) on
        # ANY source veto every commit this run. select_unique_jobs collapses them before the writer sees them.
        orig_identity_dup = any(
            len({(str(j.get("source_id") or ""), str(j.get("source_job_id") or "")) for j in r_["jobs"]}) != len(r_["jobs"])
            for r_ in task_reports
        )
        for rep, src in zip(task_reports, source_reports):
            keys = {(str(j.get("source_id") or ""), str(j.get("source_job_id") or "")) for j in rep["jobs"]}
            key_str = {k: f"{k[0]}/{k[1]}"[:160] for k in keys}
            rej = sum(1 for k in keys if key_str[k] in rejected_keys)
            dups = {k for k in keys if key_str[k] in duplicate_keys}
            persisted = keys & key_sets["persisted_source_keys"]
            # A raced row was written by the other run, so it is neither persisted here nor failed here.
            raced = sum(1 for k in keys if key_str[k] in race_keys)
            src.update(validated=len(keys) - rej, rejected=rej,
                       salary_sanitized=sum(1 for k in keys if key_str[k] in sanitized_keys),
                       duplicate_skipped=len(dups),
                       race_skipped=raced,
                       inserted=len(keys & key_sets["inserted_source_keys"]), updated=len(keys & key_sets["updated_source_keys"]),
                       verified=len({(str(j.get("source_id") or ""), str(j.get("source_job_id") or "")) for j in rep["jobs"] if j.get("verified")}
                                    & (key_sets["inserted_source_keys"] | key_sets["updated_source_keys"])),
                       # not persisted for a reason other than rejection/duplicate (stopped writes, withheld writes)
                       failed=(len(keys) - rej - len(dups) - raced - len(persisted)) if writes_attempted else 0,
                       expired=expired_by_source.get(src["source"], 0))
            if "measures" in rep:  # metric only: never an input to the health condition below
                src.update(rep["measures"], jobs_persisted=len(persisted) if writes_attempted and not dry_run else None)
            if (src["source_type"] == "workday" and rep["completed"] and writes_attempted and not rej
                    and not db_stats.get("persistence_failed") and (keys - dups) <= key_sets["persisted_source_keys"]):
                workday_schedule.record_attempt(wd_boards, src["source"], now_dt, wd_lim, ok=True)
                workday_schedule.mark_persisted(wd_boards, src["source"], now_dt)
                wd_persisted += 1
            if cond_ctx is not None and src["source_type"] != "workday":
                b_stat = board_status_map.get(src["source"]) or {}
                cond_ctx.finalize_board(
                    src["source"], jobs=rep["jobs"], completed=bool(b_stat.get("completed")),
                    is_full_coverage=bool(b_stat.get("is_full_coverage")), error=b_stat.get("error"),
                    unchanged=bool(rep.get("unchanged")), writes_attempted=bool(writes_attempted), dry_run=dry_run,
                    persisted_keys=key_sets["persisted_source_keys"], board_rejected=rej, board_duplicates=len(dups),
                    global_veto=bool(db_stats.get("persistence_failed")) or bool(duplicates) or orig_identity_dup,
                )
        apply_write_outcomes(source_reports, failed_sources, all_failed_sources, db_stats,
                             writes_attempted=writes_attempted, dry_run=dry_run)

        for src in source_reports:
            if src["source_type"] == "workday":
                entry = wd_boards.get(src["source"], {})
                src.update(next_eligible_at=entry.get("next_eligible_at"), last_success_at=entry.get("last_success_at"),
                           cooldown_reason=entry.get("last_reason"))
        if wd_plan and not dry_run:
            workday_schedule.save_state(wd_state_path, wd_boards)
        if cond_ctx is not None and cond_ctx.dirty and not dry_run and cond_path:
            conditional_state.save_state(cond_path, cond_ctx.boards)

        category_counts: dict[str, int] = {}
        for j in to_insert:
            cat = str(j.get("company_category") or "OTHER_STARTUPS")
            category_counts[cat] = category_counts.get(cat, 0) + 1

        greenhouse_jobs = [
            job for report in task_reports if report["source_type"] == "greenhouse"
            for job in report["jobs"]
        ]
        greenhouse_inspection = {
            "fetched": len(greenhouse_jobs),
            "salary_known": sum(job.get("salary_min") is not None or job.get("salary_max") is not None for job in greenhouse_jobs),
            "salary_null": sum(job.get("salary_min") is None and job.get("salary_max") is None for job in greenhouse_jobs),
            "country_known": sum(bool(job.get("country_code")) for job in greenhouse_jobs),
            "country_unknown": sum(not job.get("country_code") for job in greenhouse_jobs),
            "posted_at_known": sum(bool(job.get("posted_at")) for job in greenhouse_jobs),
            "posted_at_unknown": sum(not job.get("posted_at") for job in greenhouse_jobs),
            "descriptions_over_4000": sum(len(job.get("description") or "") > 4000 for job in greenhouse_jobs),
            "description_tail_samples": [
                {"source_job_id": job.get("source_job_id"), "characters": len(job.get("description") or ""),
                 "tail": (job.get("description") or "")[-160:]}
                for job in greenhouse_jobs if len(job.get("description") or "") > 4000
            ][:3],
            "date_samples": [
                {"source_job_id": job.get("source_job_id"), "posted_at": job.get("posted_at"),
                 "last_seen_at": job.get("last_seen_at")}
                for job in greenhouse_jobs[:5]
            ],
            "identity_samples": [
                {"source_id": job.get("source_id"), "source_job_id": job.get("source_job_id"),
                 "dedupe_hash": job.get("dedupe_hash"), "apply_url": job.get("apply_url")}
                for job in greenhouse_jobs[:5]
            ],
        }

        # A board that answers with zero postings still counts as a completed board, which is correct: an empty
        # board is a real answer. It must not read as a productive run, so a run that wrote no job at all says so
        # in the guard reason and names the boards. The exit code is untouched by this.
        workday_zero_job_boards = sorted(
            src["source"] for src in source_reports
            if src.get("source_type") == "workday" and src.get("completed")
            and not (src.get("inserted") or src.get("updated"))
        )
        wd_truncated = [r for r in source_reports if r.get("truncated")]
        workday_jobs_written = sum(
            int(src.get("inserted") or 0) + int(src.get("updated") or 0)
            for src in source_reports if src.get("source_type") == "workday"
        )

        if dry_run:
            guard_block_reason = "dry_run: projections only, nothing was written or expired"
        elif blocking_failures:
            guard_block_reason = (
                f"write_withheld: {len(failed_sources)} failed source(s) in this run; "
                "no inserts, updates, company sync or expiry"
            )
        elif failed_sources and not writes_attempted:
            guard_block_reason = f"write_withheld: all {len(failed_sources)} attempted Workday board(s) failed; nothing written"
        elif db_stats.get("persistence_failed"):
            guard_block_reason = (
                "persistence_failed: a source crossed its write-error budget, its remaining rows were not "
                "written and expiry is vetoed"
            )
        elif failed_sources or rate_limited_sources:
            guard_parts = []
            if failed_sources:
                guard_parts.append(f"{len(failed_sources)} failed Workday board(s) wrote nothing")
            if rate_limited_sources:
                guard_parts.append(f"{len(rate_limited_sources)} rate-limited board(s) deferred to their cooldown")
                if wd_stopped:
                    guard_parts.append(
                        f"the Workday cohort stopped for this run after the first refusal "
                        f"({wd_stopped['deferred']} board(s) left for later fires)"
                    )
            guard_block_reason = (
                "workday_isolated: " + "; ".join(guard_parts) + "; completed boards were written; Workday never expires"
            )
        else:
            guard_block_reason = None
        if guard_block_reason is None and wd_truncated:
            guard_block_reason = (
                f"workday_truncated: {len(wd_truncated)} board(s) stopped at the page cap with postings unseen; "
                "rows were written for what was fetched and the rest of each board was not read this run"
            )
        if guard_block_reason is None and workday_jobs_written == 0 and workday_zero_job_boards:
            guard_block_reason = (
                f"workday_zero_jobs: {len(workday_zero_job_boards)} completed board(s) wrote zero jobs; "
                "the boards answered and nothing was inserted or updated"
            )
        # A Workday write run where no board was confirmed persisted (all deferred) is not a successful write:
        # it exits 3 so the job is not green and never refreshes the watchdog's freshness signal.
        noop = cohort == "workday" and not dry_run and not failed_sources and wd_persisted == 0
        if noop:
            throttled_note = (
                f"; {len(rate_limited_sources)} rate-limited board(s) deferred to their cooldown"
                if rate_limited_sources else ""
            )
            guard_block_reason = (
                f"noop_deferred: no Workday board was fetched and persisted this run ({len(wd_deferred)} deferred"
                f"{throttled_note}); not a successful write"
            )
        failed_ids = {f["source"] for f in all_failed_sources}
        return {
            "cohort": cohort or ("all" if source_filter == {"all"} else "custom"),
            "git_sha": os.environ.get("GITHUB_SHA") or None,
            "started_at": started_at,
            "finished_at": datetime.now(timezone.utc).isoformat(),
            "selected_sources": [p["id"] for p in selected_plan],
            "completed_sources": [r["source"] for r in source_reports if r["source"] not in failed_ids],
            # deferred boards made no request this run: measures unknown (null), never zero
            "deferred_sources": [{**d, **dict.fromkeys(WORKDAY_MEASURES), "deferred_reason": d["reason"]} for d in wd_deferred],
            "workday": None if not wd_plan else {
                "state_status": wd_state_status,
                "selected": len(wd_plan),
                "attempted": len(workday_reports),
                "completed": sum(1 for r in workday_reports if r["completed"] and not r.get("truncated")),
                "failed": sum(1 for r in workday_reports if not r["completed"]),
                # Coverage cut, counted apart from completed so "N completed" can never mean "N finished".
                "truncated": sum(1 for r in workday_reports if r.get("truncated")),
                "truncated_boards": [
                    {"source": r["source"], "fetched": r.get("fetched"),
                     "source_total": r.get("truncated_source_total"), "reason": r.get("truncated_reason")}
                    for r in workday_reports if r.get("truncated")
                ],
                "rate_limited": len(rate_limited_sources),
                # Set when a refusal ended the cohort for this run: which board, and how many were left. This is the
                # number that says whether stopping early converted refusals into completions or just did less work.
                "stopped_on_rate_limit": wd_stopped,
                "zero_job_boards": workday_zero_job_boards,
                "jobs_written": workday_jobs_written,
                "deferred": len(wd_deferred),
                "persisted": wd_persisted,
                "request_cap": len(wd_chosen) * wd_lim["max_pages"] * (fetchers_mod.WORKDAY_MAX_RETRIES + 1),  # max_pages/board, bounded retries
                "limits": wd_lim,
            },
            "guard_block_reason": guard_block_reason,
            "outcome": "noop_deferred" if noop else None,
            "dry_run": dry_run,
            **({"raw_snapshots": raw_snapshots.summarize(snapshot_results)} if snap_hooks else {}),
            "fetched": fetched_count,
            "selected": selected_count,
            "validated": validated_count,
            "rejected": rejected[:200],
            "rejected_count": len(rejected),
            "salary_sanitized": sanitized[:200],
            "salary_sanitized_count": len(sanitized),
            "duplicate_skipped": duplicates[:200],
            "duplicate_skipped_count": len(duplicates),
            "write_race_skipped": races[:200],
            "write_race_skipped_count": len(races),
            "skipped_by_cap": max(0, len(unique_jobs) - selected_count),
            "projected_counts": projected_counts,
            "persisted_counts": None if dry_run else {
                "inserted": db_stats["inserted"],
                "updated": db_stats["updated"],
                "unchanged": db_stats["skipped_unchanged"],
            },
            "sources_requested": sorted(source_filter),
            "total_fetched": fetched_count,
            "category_breakdown": category_counts,
            "db": db_stats,
            "expiry_vetoed": expiry_vetoed,
            "expiry_reports": expiry_reports,
            "enrichment_warnings": enrichment_warnings,
            "failed_sources": failed_sources,
            "rate_limited_sources": rate_limited_sources,
            "sources": source_reports,
            "greenhouse_inspection": greenhouse_inspection,
            "logo_enqueue": (
                getattr(writer, "logo_enqueue", None)
                if "writer" in locals() and writer is not None
                else None
            ) or {"requested": 0, "enqueued": 0, "status": "skipped", "coverage": None},
        }


NOOP_EXIT_CODE = 3  # distinct from failure (1) and refusal (2): nothing was written, so never "success"


def report_write_races(report: dict[str, Any]) -> None:
    """Surface lost compare-and-swap writes where a person will see them.

    A race the writer lost is a row another run persisted first: not a failure, so it must not fail the run,
    but it must not be invisible either - a skip nobody counts is how duplicate_skipped went unnoticed. Emits
    a workflow annotation and a line in the run's step summary, both of which render on the run page.
    """
    count = int(report.get("write_race_skipped_count") or 0)
    if count <= 0:
        return
    keys = sorted({str(r.get("source_key") or "?") for r in report.get("write_race_skipped") or []})
    shown = ", ".join(keys[:10]) + (f" (+{len(keys) - 10} more)" if len(keys) > 10 else "")
    line = f"{count} write(s) lost a compare-and-swap race and were skipped; another run persisted them first: {shown}"
    print(f"::warning::ingest: {line}", file=sys.stderr)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        try:
            with open(summary, "a", encoding="utf-8") as fh:
                fh.write(f"- **Write races skipped**: {line}\n")
        except OSError as exc:
            print(f"::warning::ingest: step summary not written: {exc}", file=sys.stderr)
PYTHON_COHORT_SHARDS: dict[str, int] = {"non-workday": 0, "workday": 1}


def python_run_coverage(cohort: str | None, run_id: str | None) -> dict[str, Any]:
    """The coverage block the source-health gate reads.

    evaluateSourceHealth builds a cycle from ingest_runs.coverage: cycle_id, shard_id, expected_shards and
    covered_shards. The Python pipeline wrote no row at all, so the gate could only ever judge the
    TypeScript shards and reported green on half the pipeline. This run is two cohorts, so a cycle is
    complete with two rows, and naming them lets the gate judge it.
    """
    covered = sorted(PYTHON_COHORT_SHARDS.values())
    return {
        "cycle_id": f"{run_id or 'local'}-python",
        "shard_id": PYTHON_COHORT_SHARDS.get(str(cohort or ""), 0),
        "expected_shards": len(covered),
        "covered_shards": covered,
    }


def ingest_run_status(report: dict[str, Any]) -> str:
    """The terminal status for a finished run, in the vocabulary the source-health gate reads."""
    if ingestion_has_errors(report):
        return "failed"
    if (report.get("failed_sources") or report.get("rate_limited_sources")
            or report.get("duplicate_skipped_count") or report.get("write_race_skipped_count")):
        return "warning"
    return "success"


def run_family_summary(report: dict[str, Any]) -> dict[str, Any]:
    """What each source family fetched, wrote, failed and left unread, from the report's own source rows."""
    families: dict[str, dict[str, int]] = {}
    failed_boards = []
    for src in report.get("sources") or []:
        fam = families.setdefault(str(src.get("source_type") or "unknown"), dict.fromkeys(
            ("boards", "boards_failed", "boards_truncated", "fetched", "inserted", "updated", "verified"), 0))
        fam["boards"] += 1
        fam["boards_truncated"] += bool(src.get("truncated"))
        for key in ("fetched", "inserted", "updated", "verified"):
            fam[key] += int(src.get(key) or 0)
        if not src.get("completed"):
            fam["boards_failed"] += 1
            failed_boards.append({"source": src.get("source"), "error": str(src.get("error") or "")[:200]})
    return {
        "families": families,
        "failed_boards": failed_boards,
        "truncated_boards": (report.get("workday") or {}).get("truncated_boards") or [],
    }


def per_source_counts(report: dict[str, Any]) -> dict[str, Any]:
    """Per-board counts for the ingest_runs row: the visits the source-health gate reads (29 Dec 2026).

    A board that was refused made no read, so it records no entry. It used to record 0, and 0 is a valid count
    to the gate - a 429-refused board therefore proved its own visit on every run that refused it, which is a
    green light over a source that has stopped answering. Left out, the board keeps its previous visit and goes
    stale in the window like any board nobody read. A completed board that found nothing still records 0: it was
    read, and nothing being posted is a fact about the board.
    """
    refused = {str(f.get("source")) for f in (report.get("rate_limited_sources") or []) if isinstance(f, dict)}
    out: dict[str, Any] = {}
    for src in report.get("sources") or []:
        if not isinstance(src, dict):
            continue
        key = src.get("source")
        if key and key not in refused:
            out[str(key)] = int(src.get("inserted") or 0) + int(src.get("updated") or 0)
    return out


def record_ingest_run(credentials, report: dict[str, Any], row_id: str | None = None) -> bool:
    """Write this cohort's row into ingest_runs, the table the source-health gate reads.

    Fail-open on the run's exit code, never silent: a record that cannot be written is announced, because a
    gate that cannot see the Python pipeline reports green on half a pipeline.
    """
    if not credentials:
        return False
    base_url, service_key = credentials[0], credentials[1]
    coverage = python_run_coverage(report.get("cohort"), os.environ.get("GITHUB_RUN_ID"))
    status = ingest_run_status(report)
    sources = report.get("sources") or []
    per_source: dict[str, Any] = per_source_counts(report)
    total_active = sum(per_source.values())
    per_source["coverage"] = coverage
    per_source["summary"] = run_family_summary(report)  # a reserved key: every reader already skips it as a source
    started, finished = report.get("started_at"), report.get("finished_at")
    duration = None
    try:
        duration = int((datetime.fromisoformat(finished) - datetime.fromisoformat(started)).total_seconds())
    except (TypeError, ValueError):
        duration = None
    row = {
        "started_at": started,
        "finished_at": finished,
        "duration_seconds": duration,
        "companies_processed": len(sources),
        "total_active": total_active,
        # Counted from the rows' own `verified` flag: a list of three families read 0 for every Workday run.
        "total_verified": sum(int(s.get("verified") or 0) for s in sources),
        "per_source_counts": per_source,
        "status": status,
    }
    # A row opened by start_ingest_run is closed in place; without one (the start write failed) the finished
    # row is inserted as before, so a run is still recorded exactly once either way.
    try:
        if row_id:
            resp = httpx.patch(
                f"{base_url}/rest/v1/ingest_runs?id=eq.{row_id}",
                headers=_ingest_runs_headers(service_key),
                json=row,
                timeout=20.0,
            )
        else:
            resp = httpx.post(
                f"{base_url}/rest/v1/ingest_runs",
                headers={"apikey": service_key, "Authorization": f"Bearer {service_key}",
                         "Content-Type": "application/json", "Prefer": "return=minimal"},
                json=[row],
                timeout=20.0,
            )
    except Exception as exc:  # fail-open, announced
        print(f"::warning::ingest: ingest_runs record NOT written: {type(exc).__name__}", file=sys.stderr)
        return False
    if resp.status_code >= 300:
        print(f"::warning::ingest: ingest_runs record NOT written: HTTP {resp.status_code}", file=sys.stderr)
        return False
    return True


RUN_RECORD_STALE_AFTER_MINUTES = 180


def _ingest_runs_headers(service_key: str) -> dict[str, str]:
    return {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
        "Prefer": "return=representation",
    }


def start_ingest_run(credentials, cohort: str | None, run_id: str | None) -> str | None:
    """Open this cohort's row as "running" before the run starts, and return its id.

    record_ingest_run writes the finished row, and a cancelled or killed run never reaches it: on 11 Dec a
    dispatched run (48825773115) was cancelled 16 minutes in and left no row at all, so the source-health gate
    could not see that a run had started and never finished. The row exists from the first second instead, and
    finish_ingest_run or record_ingest_run closes it. A row a killed process leaves open is closed as
    "interrupted" by the next run (close_stale_ingest_runs).
    """
    if not credentials:
        return None
    base_url, service_key = credentials[0], credentials[1]
    coverage = python_run_coverage(cohort, run_id)
    # No top-level "coverage" key: production ingest_runs has no such column, and PostgREST rejects a body
    # with an unknown key with a 400 that writes nothing - which is how every python cohort run since the
    # record was added left no row behind. The coverage block rides inside per_source_counts, where the
    # TypeScript writer keeps it too, so the source-health gate still reads the same cycle.
    row = {
        "started_at": datetime.now(timezone.utc).isoformat(),
        "status": "running",
        "per_source_counts": {"coverage": coverage},
    }
    try:
        resp = httpx.post(
            f"{base_url}/rest/v1/ingest_runs",
            headers=_ingest_runs_headers(service_key),
            json=[row],
            timeout=20.0,
        )
    except Exception as exc:  # fail-open, announced: bookkeeping never stops an ingest
        print(f"::warning::ingest: ingest_runs start row NOT written: {type(exc).__name__}", file=sys.stderr)
        return None
    if resp.status_code >= 300:
        print(f"::warning::ingest: ingest_runs start row NOT written: HTTP {resp.status_code}", file=sys.stderr)
        return None
    try:
        rows = resp.json()
    except Exception:
        rows = None
    if isinstance(rows, list) and rows and isinstance(rows[0], dict) and rows[0].get("id"):
        return str(rows[0]["id"])
    print("::warning::ingest: ingest_runs start row returned no id", file=sys.stderr)
    return None


def finish_ingest_run(credentials, row_id: str | None, status: str, *, error: str | None = None) -> bool:
    """Close a row opened by start_ingest_run when there is no finished report to record."""
    if not credentials or not row_id:
        return False
    base_url, service_key = credentials[0], credentials[1]
    body: dict[str, Any] = {"status": status, "finished_at": datetime.now(timezone.utc).isoformat()}
    if error:
        body["error"] = error
    try:
        resp = httpx.patch(
            f"{base_url}/rest/v1/ingest_runs?id=eq.{row_id}",
            headers=_ingest_runs_headers(service_key),
            json=body,
            timeout=20.0,
        )
    except Exception as exc:
        print(f"::warning::ingest: ingest_runs close NOT written: {type(exc).__name__}", file=sys.stderr)
        return False
    if resp.status_code >= 300:
        print(f"::warning::ingest: ingest_runs close NOT written: HTTP {resp.status_code}", file=sys.stderr)
        return False
    return True


STALE_CLOSE_NOTE = (
    "no finish recorded: the run process died before it could close the run. finished_at is when the reaper "
    "noticed it, not when the run ended, so no duration is recorded"
)


def close_stale_ingest_runs(credentials, *, max_age_minutes: int = RUN_RECORD_STALE_AFTER_MINUTES) -> bool:
    """Close a row a killed process left open, so the next run does not inherit an open attempt.

    Two kinds of row reach this sweep with no finish recorded, and they are closed differently:

      * ``running`` - the process died mid-run. The status becomes ``interrupted``, which is what happened to it.
      * ``failed``  - the process recorded the failure and then died before it could write the finish. The status
        stays ``failed``: the failure is the fact, and rewriting it as ``interrupted`` would lose it. Three rows from
        14 Dec sat in exactly this shape and were invisible to a sweep that only looked for ``running``.

    In both cases ``finished_at`` is the moment the sweep noticed, not the moment the run ended, the error text says
    so, and ``duration_seconds`` is left alone rather than computed from a time nobody knows. A duration invented from
    the reaper's clock would read as a real measurement for the rest of the table's life.

    Only rows older than any run this pipeline makes, so a live concurrent cohort is never touched.
    """
    if not credentials:
        return False
    base_url, service_key = credentials[0], credentials[1]
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=max_age_minutes)
    finished_at = datetime.now(timezone.utc).isoformat()
    ok = True
    for status, body in (
        ("running", {"status": "interrupted", "finished_at": finished_at, "error": STALE_CLOSE_NOTE}),
        # No status key: a failed row stays failed, it only gains the finish it never got.
        ("failed", {"finished_at": finished_at, "error": STALE_CLOSE_NOTE}),
    ):
        query = f"status=eq.{status}&finished_at=is.null&started_at=lt.{quote(cutoff.isoformat(), safe='')}"
        try:
            resp = httpx.patch(
                f"{base_url}/rest/v1/ingest_runs?{query}",
                headers=_ingest_runs_headers(service_key),
                json=body,
                timeout=20.0,
            )
        except Exception as exc:
            print(f"::warning::ingest: stale ingest_runs close failed ({status}): {type(exc).__name__}", file=sys.stderr)
            ok = False
            continue
        if resp.status_code >= 300:
            print(f"::warning::ingest: stale ingest_runs close failed ({status}): HTTP {resp.status_code}", file=sys.stderr)
            ok = False
    return ok


def _close_run(state: dict[str, Any], status: str, error: str | None = None) -> bool:
    """Close the open row once. The signal handler and the exception path both come through here."""
    if state.get("closed") or not state.get("credentials") or not state.get("row"):
        return False
    state["closed"] = True
    return finish_ingest_run(state["credentials"], state["row"], status, error=error)


def install_cancel_handler(state: dict[str, Any]) -> None:
    """Record a cancelled run before the process dies. GitHub cancels with SIGINT, then SIGTERM."""
    if not state.get("row"):
        return

    def _handler(signum: int, _frame: Any) -> None:
        _close_run(state, "cancelled", f"cancelled by signal {signum}: the run did not finish")
        raise SystemExit(130)

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, _handler)
        except (ValueError, OSError):
            print(f"::warning::ingest: could not install a handler for signal {sig}", file=sys.stderr)


def exit_code_for(report: dict[str, Any]) -> int:
    if ingestion_has_errors(report):
        return 1
    return NOOP_EXIT_CODE if report.get("outcome") == "noop_deferred" else 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Master CLI Runner for 3-Layer High-Volume Ingestion")
    parser.add_argument(
        "--source",
        action="append",
        default=None,
        help="Source filter: all, layer1, layer2, layer3, greenhouse, lever, ashby, smartrecruiters, workday, amazon, microsoft, jobspy, arbeitnow, or slug",
    )
    parser.add_argument(
        "--cohort",
        choices=sorted(COHORTS),
        default=None,
        help="Independent cohort: workday or non-workday (exact partition by source type; not combinable with --source)",
    )
    add_write_mode_arguments(parser)
    parser.add_argument("--baseline-count", type=int, default=0, help="Baseline active job count for 50%% drop guard")
    args = parser.parse_args()

    run_state: dict[str, Any] = {"credentials": None, "row": None, "closed": False}
    try:
        dry_run = dry_run_from_args(args)
        validate_row_cap(
            dry_run=dry_run, max_rows=args.max_rows, no_expire=args.no_expire,
            allow_uncapped=args.production, allow_expire=not args.no_expire,
        )
        # The row exists before the first source is fetched. record_ingest_run writes the finished row, which a
        # cancelled or killed run never reaches; this is what makes such a run visible to the health gate.
        if not dry_run:
            try:
                run_state["credentials"] = resolve_write_credentials()
            except WriteAuthorizationError:
                run_state["credentials"] = None  # the engine refuses the write itself, with its own message
            if run_state["credentials"]:
                close_stale_ingest_runs(run_state["credentials"])
                run_state["row"] = start_ingest_run(
                    run_state["credentials"], args.cohort, os.environ.get("GITHUB_RUN_ID")
                )
                install_cancel_handler(run_state)
        try:
            report = asyncio.run(
                run_master_ingestion(
                    sources=args.source,
                    dry_run=dry_run,
                    max_rows=args.max_rows,
                    no_expire=args.no_expire,
                    allow_uncapped=args.production,
                    allow_expire=not args.no_expire,
                    baseline_active_count=args.baseline_count,
                    cohort=args.cohort,
                )
            )
        except BaseException as exc:  # a cancel or a crash still leaves a closed row
            _close_run(
                run_state,
                "cancelled" if isinstance(exc, (KeyboardInterrupt, SystemExit)) else "failed",
                f"{type(exc).__name__}: the run did not finish",
            )
            raise
    except (WriteAuthorizationError, SourceSelectionError) as exc:
        _close_run(run_state, "failed", f"{type(exc).__name__}: write mode refused")
        print(str(exc), file=sys.stderr)
        raise SystemExit(2)
    print(json.dumps(report, indent=2))
    report_write_races(report)
    # A dry run writes nothing, so it records nothing. Any other run records what it did into the table the
    # source-health gate reads; a failure here is announced and never changes the exit code.
    if not dry_run:
        try:
            if record_ingest_run(resolve_write_credentials(), report, row_id=run_state["row"]):
                run_state["closed"] = True
            else:
                # The finished report could not be written. Close the row anyway, with the status the run
                # earned, so it does not sit "running" until the next run's sweep: the gate should judge this
                # run, not a stale open attempt. It carries no per-source counts, and the error says so.
                _close_run(
                    run_state,
                    ingest_run_status(report),
                    "the finished report could not be written; closed without per-source counts",
                )
        except Exception as exc:
            print(f"::warning::ingest: ingest_runs record skipped: {type(exc).__name__}", file=sys.stderr)
    code = exit_code_for(report)
    if code == 1:
        print("ingestion failed: source, persistence, or expiry errors were reported", file=sys.stderr)
    elif code == NOOP_EXIT_CODE:
        print("ingestion no-op: every Workday board was deferred; nothing was written", file=sys.stderr)
    if code:
        raise SystemExit(code)


if __name__ == "__main__":
    main()
