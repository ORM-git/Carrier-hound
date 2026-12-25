"""
Per-cohort ingestion reports and the honest aggregate (stdlib only, so CI needs no extra installs).

    python -m scripts.scraper.ingest_report cohort --cohort workday --report r.json --exit-code 1 --out s.json
    python -m scripts.scraper.ingest_report aggregate --dir reports --expect non-workday,workday

A cohort has three outcomes, and they are deliberately distinct (owner 25 Dec 2026):

  ok        the cohort ran and wrote. Counts toward coverage.
  deferred  rate limited, and every selected board carried a recorded cooldown. Not a failure and not progress:
            it does not redden the fire and it does not count toward coverage.
  failed    a board failed, a cohort deferred for a reason other than a recorded cooldown, or a deferred cohort
            deferred twice in a row (the cooldown is not clearing - the clause that stops "deferred" becoming a
            hiding place). A missing report counts as failed, never as zero.

The aggregate is "ok" only when every expected cohort is ok, "deferred" when none failed and at least one
deferred, and "failed" otherwise. Only "ok" and "deferred" exit 0: a legitimate deferral is not a red fire, and
it is not a green one either. Fetched jobs are not newly added jobs: only persisted counts from a write run are
confirmed writes, dry runs report projections.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any


PER_SOURCE_COLUMNS = ("source", "status", "fetched", "validated", "rejected", "salary_sanitized", "duplicate_skipped",
                      "inserted", "updated", "failed", "expired", "cooldown_reason", "next_eligible_at", "last_success_at")
# Per-board Workday request observations (run_ingestion) and terminal cause; null means unknown, never zero.
WORKDAY_MEASURES = ("request_host", "http_requests", "status_counts", "network_errors", "retry_after_seconds_seen",
                    "pages_requested", "elapsed_seconds", "jobs_fetched", "jobs_persisted", "trigger_status", "error_class",
                    "source_total", "pagination_complete")
WORKDAY_BOARD_COLUMNS = ("source", *WORKDAY_MEASURES, "deferred_reason")


def workday_totals(boards: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Totals over boards with a known request count; None when no board was measured (unknown, not zero)."""
    known = [b for b in boards if isinstance(b.get("http_requests"), int)]
    if not known:
        return None
    statuses: dict[str, int] = {}
    for b in known:
        for code, n in (b.get("status_counts") or {}).items():
            statuses[str(code)] = statuses.get(str(code), 0) + int(n)
    classes: dict[str, int] = {}
    for b in boards:
        if b.get("error_class"):
            classes[str(b["error_class"])] = classes.get(str(b["error_class"]), 0) + 1
    return {"boards_measured": len(known), "http_requests": sum(b["http_requests"] for b in known),
            "network_errors": sum(int(b.get("network_errors") or 0) for b in known),
            "status_counts": dict(sorted(statuses.items())), "boards_by_error_class": dict(sorted(classes.items()))}


def cohort_summary(report: dict[str, Any] | None, exit_code: str | int | None, cohort: str,
                   prior_deferral_streak: int = 0) -> dict[str, Any]:
    code = str(exit_code) if exit_code not in (None, "") else "n/a"
    if not isinstance(report, dict):
        return {"cohort": cohort, "status": "no_report", "exit_code": code, "counts_toward_coverage": False}
    db = report.get("db") if isinstance(report.get("db"), dict) else {}
    dry_run = bool(report.get("dry_run", True))
    persisted = report.get("persisted_counts") if not dry_run else None
    failed = [
        {"source": str(f.get("source")), "error": str(f.get("error") or "")[:300].replace("\n", " ")}
        for f in (report.get("failed_sources") or []) if isinstance(f, dict)
    ]
    # A deferred no-op never wrote anything, so it is never ok, whatever exit code the runner reported.
    deferred_noop = str(report.get("guard_block_reason") or "").split(":")[0] == "noop_deferred"
    wd_boards = [
        {k: b.get(k) for k in WORKDAY_BOARD_COLUMNS}
        for b in [*(src for src in (report.get("sources") or []) if isinstance(src, dict) and src.get("source_type") == "workday"),
                  *(d for d in (report.get("deferred_sources") or []) if isinstance(d, dict))]
    ]
    # Deferral is legitimate only when every deferred board carries a recorded cooldown AND the cohort has not
    # deferred on the previous run. Anything else is a failure: a deferral with no cooldown recorded is not a rate
    # limit we understand, and a second consecutive deferral means the cooldown is not clearing.
    deferred_boards = [d for d in (report.get("deferred_sources") or []) if isinstance(d, dict)]
    # Classify by the reason the runner wrote, not by whether a timestamp happens to be present: a cold start can
    # legitimately carry no next_eligible_at, and the reason is the thing that says why the board was not attempted.
    kinds = [classify_deferral_reason(d.get("reason")) for d in deferred_boards]
    recorded_cooldown = bool(deferred_boards) and all(kind is not None for kind in kinds)
    shut_out = any(kind == "shut_out" for kind in kinds)
    is_deferred = code == "3" or (code == "0" and deferred_noop)
    # The status is decided BEFORE the streak moves. A run that did not legitimately defer must not advance the
    # streak, or the next legitimate deferral reddens as "deferred on consecutive runs" for the wrong reason.
    if not is_deferred:
        status = "ok" if code == "0" else "failed"
    elif not recorded_cooldown:
        status = "failed"
    elif shut_out:
        status = "failed"
    elif int(prior_deferral_streak) + 1 >= 2:
        status = "failed"
    else:
        status = "deferred_noop"
    # Only a legitimate deferral advances the streak, and it keeps advancing once red: a run that stays deferred
    # must stay red, not alternate red/deferred/red as the counter resets each time it fires.
    legit_deferral = is_deferred and recorded_cooldown and not shut_out
    streak = int(prior_deferral_streak) + 1 if legit_deferral else 0
    return {
        "cohort": cohort,
        # deferred_noop is never ok: it did not write, so the aggregate is never green on it, but it does not
        # redden the fire either - that is the whole distinction this status exists for.
        "status": status,
        "counts_toward_coverage": status == "ok",
        "deferral": {
            "streak": streak,
            "recorded_cooldown": recorded_cooldown,
            "boards": [{"source": str(d.get("source")), "next_eligible_at": d.get("next_eligible_at")}
                       for d in deferred_boards],
            "reason": ("deferred on consecutive runs" if is_deferred and status == "failed" and recorded_cooldown and not shut_out
                       else "the service refused every board (rate-limited stop); this is a shut-out, not a cooldown"
                       if is_deferred and shut_out
                       else "deferred without a recorded cooldown" if is_deferred and not recorded_cooldown
                       else None),
        },
        "exit_code": code,
        "dry_run": dry_run,
        "git_sha": report.get("git_sha"),
        "started_at": report.get("started_at"),
        "finished_at": report.get("finished_at"),
        "selected_sources": len(report.get("selected_sources") or report.get("sources") or []),
        "completed_sources": len(report.get("completed_sources") or []),
        "enrichment_warnings": report.get("enrichment_warnings") or [],
        "failed_sources": failed,
        "fetched": report.get("fetched"),
        "deduped": report.get("selected"),
        "validated": report.get("validated"),
        "rejected": int(report.get("rejected_count") or len(report.get("rejected") or [])),
        "rejected_samples": [
            {k: str(r.get(k) or "")[:160] for k in ("source_key", "stage", "code", "reason")}
            for r in (report.get("rejected") or [])[:10] if isinstance(r, dict)
        ],
        "failed_writes": int(db.get("failed_writes") or 0),
        "workday": report.get("workday"),
        "workday_boards": wd_boards,
        "workday_totals": workday_totals(wd_boards),
        "deferred_sources": [
            {"source": str(d.get("source")), "reason": str(d.get("reason") or "")[:120], "next_eligible_at": d.get("next_eligible_at")}
            for d in (report.get("deferred_sources") or []) if isinstance(d, dict)
        ],
        "salary_sanitized": int(report.get("salary_sanitized_count") or 0),
        "duplicate_skipped": int(report.get("duplicate_skipped_count") or 0),
        "duplicate_samples": [
            {k: str(r.get(k) or "")[:160] for k in ("source_key", "stage", "code", "reason")}
            for r in (report.get("duplicate_skipped") or [])[:10] if isinstance(r, dict)
        ],
        "per_source": [
            {k: src.get(k) for k in PER_SOURCE_COLUMNS}
            for src in (report.get("sources") or []) if isinstance(src, dict)
        ],
        "projected": report.get("projected_counts") if dry_run else None,
        "confirmed_writes": None if dry_run or not isinstance(persisted, dict) else {
            "inserted": persisted.get("inserted"),
            "updated": persisted.get("updated"),
            "unchanged": persisted.get("unchanged"),
            "expired": db.get("expired"),
        },
        "persistence_failed": bool(db.get("persistence_failed")),
        "write_errors": [str(e)[:300] for e in (db.get("write_errors") or [])][:10],
        "expiry_failures": [
            str(e.get("source_id")) for e in (report.get("expiry_reports") or [])
            if isinstance(e, dict) and e.get("status") == "failed"
        ],
        "guard_block_reason": report.get("guard_block_reason"),
        "logo_enqueue": {
            "requested": int((report.get("logo_enqueue") or {}).get("requested", 0)),
            "enqueued": int((report.get("logo_enqueue") or {}).get("enqueued", 0)),
            "status": str((report.get("logo_enqueue") or {}).get("status", "skipped")),
            "coverage": (report.get("logo_enqueue") or {}).get("coverage"),
        },
    }


# Failure heading per guard_block_reason prefix (set by run_ingestion), so it states what actually happened.
FAILED_HEADINGS = {
    "write_withheld": "Failed sources (this cohort's writes and expiry withheld)",
    "workday_isolated": ("Failed Workday boards (isolated): these boards saved nothing; "
                         "completed boards may have saved; Workday never expires jobs"),
    "persistence_failed": "Failed sources (these saved nothing; writes stopped on a persistence failure, expiry vetoed)",
    "dry_run": "Failed sources (dry run: nothing was written or expired)",
    "workday_truncated": ("Workday coverage cut (page cap): these boards saved what they fetched; the postings "
                          "beyond the cap were not read this run"),
}
NOOP_BANNER = ("**No-op: every selected Workday board was deferred; nothing was written. Not a successful run.** "
               "Deferred, not failed: while every board's cooldown is recorded and this is not the second "
               "consecutive deferral, it does not redden the fire and it does not count toward coverage.")

STUCK_BANNER = "**Deferral stuck: a cohort that deferred again with its cooldown already expired, or twice in a row. The cooldown is not clearing, so this is a failure, not a rate limit.**"

# Consecutive-deferral state, carried between runs beside the Workday cooldown file. The runner rewrites its own
# state file on every run and would drop a key it does not own, so this is a separate file rather than a field.
# One streak file per cohort. The streak is a property of the COHORT's outcome - the runner's own cohort-level
# guard (noop_deferred / exit 3) is what says "this cohort deferred", and the board list is the evidence for it.
# A cohort of twenty boards where nineteen defer and one writes is not a deferred cohort; a cohort where every
# board deferred is. Nothing here reads the first board's reason to decide, and nothing here counts boards.
#
# Per cohort, because two cohorts run in one workflow run and each writes its own file: one cache key cannot take
# two savers, and a shared file would have the second cohort overwrite the first one's entry.
STREAK_FILENAME_TEMPLATE = "deferral-streak-{cohort}.json"

# Every reason the runner actually writes for a board it did not attempt, matched by prefix:
#   workday_schedule.py:91  "persisted cooldown: ..."  -> deferred (the board is cooling down)
#   run_ingestion.py:491    "run budget"               -> deferred (the run ran out of time)
#   workday_schedule.py:147 "rate-limited stop"        -> shut-out (WORKDAY_STOP_AFTER_CONSECUTIVE_REFUSALS = 8
#                                                         refusals in a row: the service is refusing us, not
#                                                         pacing us). Red, and the case that actually happens at
#                                                         a 92% refusal rate.
# A cell per reason, so a fourth one added later fails a test instead of silently turning a real deferral red.
DEFERRAL_REASONS: tuple[tuple[str, str], ...] = (
    ("persisted cooldown", "deferred"),
    ("run budget", "deferred"),
    ("rate-limited stop", "shut_out"),
)


def classify_deferral_reason(reason: object) -> str | None:
    """'deferred', 'shut_out', or None when the reason is not one the runner writes."""
    text = str(reason or "").strip().lower()
    for prefix, kind in DEFERRAL_REASONS:
        if text.startswith(prefix):
            return kind
    return None


def read_streak(path: str | None) -> int:
    """The consecutive deferred runs recorded for this cohort; 0 when the file is missing or unreadable."""
    if not path:
        return 0
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        value = data.get("streak")
        return int(value) if isinstance(value, int) and value >= 0 else 0
    except Exception:
        return 0


def write_streak(path: str | None, streak: int) -> None:
    """Record this run's streak for this cohort. Never raises: a state file problem must not change an outcome."""
    if not path:
        return
    try:
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps({"streak": max(0, int(streak))}, indent=2), encoding="utf-8")
        tmp.replace(target)
    except Exception:
        return


def cohort_summary(report: dict[str, Any] | None, exit_code: str | int | None, cohort: str,
                   prior_deferral_streak: int = 0) -> dict[str, Any]:
    code = str(exit_code) if exit_code not in (None, "") else "n/a"
    if not isinstance(report, dict):
        return {"cohort": cohort, "status": "no_report", "exit_code": code, "counts_toward_coverage": False}
    db = report.get("db") if isinstance(report.get("db"), dict) else {}
    dry_run = bool(report.get("dry_run", True))
    persisted = report.get("persisted_counts") if not dry_run else None
    failed = [
        {"source": str(f.get("source")), "error": str(f.get("error") or "")[:300].replace("\n", " ")}
        for f in (report.get("failed_sources") or []) if isinstance(f, dict)
    ]
    # A deferred no-op never wrote anything, so it is never ok, whatever exit code the runner reported.
    deferred_noop = str(report.get("guard_block_reason") or "").split(":")[0] == "noop_deferred"
    wd_boards = [
        {k: b.get(k) for k in WORKDAY_BOARD_COLUMNS}
        for b in [*(src for src in (report.get("sources") or []) if isinstance(src, dict) and src.get("source_type") == "workday"),
                  *(d for d in (report.get("deferred_sources") or []) if isinstance(d, dict))]
    ]
    # Deferral is legitimate only when every deferred board carries a recorded cooldown AND the cohort has not
    # deferred on the previous run. Anything else is a failure: a deferral with no cooldown recorded is not a rate
    # limit we understand, and a second consecutive deferral means the cooldown is not clearing.
    deferred_boards = [d for d in (report.get("deferred_sources") or []) if isinstance(d, dict)]
    # Classify by the reason the runner wrote, not by whether a timestamp happens to be present: a cold start can
    # legitimately carry no next_eligible_at, and the reason is the thing that says why the board was not attempted.
    kinds = [classify_deferral_reason(d.get("reason")) for d in deferred_boards]
    recorded_cooldown = bool(deferred_boards) and all(kind is not None for kind in kinds)
    shut_out = any(kind == "shut_out" for kind in kinds)
    is_deferred = code == "3" or (code == "0" and deferred_noop)
    # The status is decided BEFORE the streak moves. A run that did not legitimately defer must not advance the
    # streak, or the next legitimate deferral reddens as "deferred on consecutive runs" for the wrong reason.
    if not is_deferred:
        status = "ok" if code == "0" else "failed"
    elif not recorded_cooldown:
        status = "failed"
    elif shut_out:
        status = "failed"
    elif int(prior_deferral_streak) + 1 >= 2:
        status = "failed"
    else:
        status = "deferred_noop"
    # Only a legitimate deferral advances the streak, and it keeps advancing once red: a run that stays deferred
    # must stay red, not alternate red/deferred/red as the counter resets each time it fires.
    legit_deferral = is_deferred and recorded_cooldown and not shut_out
    streak = int(prior_deferral_streak) + 1 if legit_deferral else 0
    return {
        "cohort": cohort,
        # deferred_noop is never ok: it did not write, so the aggregate is never green on it, but it does not
        # redden the fire either - that is the whole distinction this status exists for.
        "status": status,
        "counts_toward_coverage": status == "ok",
        "deferral": {
            "streak": streak,
            "recorded_cooldown": recorded_cooldown,
            "boards": [{"source": str(d.get("source")), "next_eligible_at": d.get("next_eligible_at")}
                       for d in deferred_boards],
            "reason": ("deferred on consecutive runs" if is_deferred and status == "failed" and recorded_cooldown and not shut_out
                       else "the service refused every board (rate-limited stop); this is a shut-out, not a cooldown"
                       if is_deferred and shut_out
                       else "deferred without a recorded cooldown" if is_deferred and not recorded_cooldown
                       else None),
        },
        "exit_code": code,
        "dry_run": dry_run,
        "git_sha": report.get("git_sha"),
        "started_at": report.get("started_at"),
        "finished_at": report.get("finished_at"),
        "selected_sources": len(report.get("selected_sources") or report.get("sources") or []),
        "completed_sources": len(report.get("completed_sources") or []),
        "enrichment_warnings": report.get("enrichment_warnings") or [],
        "failed_sources": failed,
        "fetched": report.get("fetched"),
        "deduped": report.get("selected"),
        "validated": report.get("validated"),
        "rejected": int(report.get("rejected_count") or len(report.get("rejected") or [])),
        "rejected_samples": [
            {k: str(r.get(k) or "")[:160] for k in ("source_key", "stage", "code", "reason")}
            for r in (report.get("rejected") or [])[:10] if isinstance(r, dict)
        ],
        "failed_writes": int(db.get("failed_writes") or 0),
        "workday": report.get("workday"),
        "workday_boards": wd_boards,
        "workday_totals": workday_totals(wd_boards),
        "deferred_sources": [
            {"source": str(d.get("source")), "reason": str(d.get("reason") or "")[:120], "next_eligible_at": d.get("next_eligible_at")}
            for d in (report.get("deferred_sources") or []) if isinstance(d, dict)
        ],
        "salary_sanitized": int(report.get("salary_sanitized_count") or 0),
        "duplicate_skipped": int(report.get("duplicate_skipped_count") or 0),
        "duplicate_samples": [
            {k: str(r.get(k) or "")[:160] for k in ("source_key", "stage", "code", "reason")}
            for r in (report.get("duplicate_skipped") or [])[:10] if isinstance(r, dict)
        ],
        "per_source": [
            {k: src.get(k) for k in PER_SOURCE_COLUMNS}
            for src in (report.get("sources") or []) if isinstance(src, dict)
        ],
        "projected": report.get("projected_counts") if dry_run else None,
        "confirmed_writes": None if dry_run or not isinstance(persisted, dict) else {
            "inserted": persisted.get("inserted"),
            "updated": persisted.get("updated"),
            "unchanged": persisted.get("unchanged"),
            "expired": db.get("expired"),
        },
        "persistence_failed": bool(db.get("persistence_failed")),
        "write_errors": [str(e)[:300] for e in (db.get("write_errors") or [])][:10],
        "expiry_failures": [
            str(e.get("source_id")) for e in (report.get("expiry_reports") or [])
            if isinstance(e, dict) and e.get("status") == "failed"
        ],
        "guard_block_reason": report.get("guard_block_reason"),
        "logo_enqueue": {
            "requested": int((report.get("logo_enqueue") or {}).get("requested", 0)),
            "enqueued": int((report.get("logo_enqueue") or {}).get("enqueued", 0)),
            "status": str((report.get("logo_enqueue") or {}).get("status", "skipped")),
            "coverage": (report.get("logo_enqueue") or {}).get("coverage"),
        },
    }


# Failure heading per guard_block_reason prefix (set by run_ingestion), so it states what actually happened.
FAILED_HEADINGS = {
    "write_withheld": "Failed sources (this cohort's writes and expiry withheld)",
    "workday_isolated": ("Failed Workday boards (isolated): these boards saved nothing; "
                         "completed boards may have saved; Workday never expires jobs"),
    "persistence_failed": "Failed sources (these saved nothing; writes stopped on a persistence failure, expiry vetoed)",
    "dry_run": "Failed sources (dry run: nothing was written or expired)",
    "workday_truncated": ("Workday coverage cut (page cap): these boards saved what they fetched; the postings "
                          "beyond the cap were not read this run"),
}
NOOP_BANNER = ("**No-op: every selected Workday board was deferred; nothing was written. Not a successful run.** "
               "Deferred, not failed: while every board's cooldown is recorded and this is not the second "
               "consecutive deferral, it does not redden the fire and it does not count toward coverage.")

STUCK_BANNER = "**Deferral stuck: a cohort that deferred again with its cooldown already expired, or twice in a row. The cooldown is not clearing, so this is a failure, not a rate limit.**"

def _truncated_summary(boards: list[dict[str, Any]]) -> str:
    """The boards a page cap stopped, each with the total the board itself stated (unknown when it stated none)."""
    if not boards:
        return "0"
    parts = []
    for b in boards:
        total = b.get("source_total")
        got = b.get("fetched")
        parts.append(f"{b.get('source')} {got} of {total if total is not None else 'unknown'}")
    return f"{len(boards)} board(s): " + ", ".join(parts)


def render_cohort(s: dict[str, Any]) -> str:
    title = f"### Python ingestion [{s['cohort']}]: {s['status'].upper()} (exit {s['exit_code']})"
    if s["status"] == "no_report":
        return f"{title}\n\nNo report: auth refusal, crash or timeout before the runner printed it. Counts unknown, not zero."
    deferral = s.get("deferral") or {}
    rows = [
        ("mode", "DRY RUN (projections only)" if s["dry_run"] else "write"),
        ("sha", s.get("git_sha")), ("started", s.get("started_at")), ("finished", s.get("finished_at")),
        ("sources selected / completed / failed",
         f"{s['selected_sources']} / {s['completed_sources']} / {len(s['failed_sources'])}"),
        ("fetched (not new jobs)", s.get("fetched")), ("unique after dedupe", s.get("deduped")),
        ("validated / rejected", f"{s.get('validated')} / {s.get('rejected', 0)}"),
        ("salary sanitized (non-finite -> null, job kept)", s.get("salary_sanitized", 0)),
        ("duplicate apply_url skipped (existing job kept; not a failure)", s.get("duplicate_skipped", 0)),
    ]
    wd = s.get("workday")
    if isinstance(wd, dict):
        rows.append(("workday selected / attempted / completed / failed / truncated / deferred",
                     f"{wd.get('selected')} / {wd.get('attempted')} / {wd.get('completed')} / {wd.get('failed')} / "
                     f"{wd.get('truncated', 0)} / {wd.get('deferred')}"))
        # Its own line, with the board's own total, so a truncated board is never read as a finished one.
        rows.append(("workday truncated (page cap; postings beyond it were not read)",
                     _truncated_summary(wd.get("truncated_boards") or [])))
        rows.append(("workday cooldown state", f"{wd.get('state_status')} (request cap {wd.get('request_cap')})"))
        t = s.get("workday_totals")
        rows.append(("workday requests observed / network errors (boards measured)",
                     "unknown" if not t else f"{t['http_requests']} / {t['network_errors']} ({t['boards_measured']})"))
        rows.append(("workday HTTP status counts", "unknown" if not t else json.dumps(t["status_counts"])))
        rows.append(("workday boards by error class", "unknown" if not t else json.dumps(t["boards_by_error_class"])))
    if s["dry_run"]:
        p = s.get("projected") or {}
        rows.append(("projected insert / update / unchanged", f"{p.get('inserted')} / {p.get('updated')} / {p.get('unchanged')}"))
    else:
        c = s.get("confirmed_writes") or {}
        rows += [("confirmed inserted", c.get("inserted")), ("confirmed updated", c.get("updated")),
                 ("unchanged", c.get("unchanged")), ("failed writes", s.get("failed_writes", 0)),
                 ("expired", c.get("expired"))]
    rows += [("persistence failed", s["persistence_failed"]), ("guard", s.get("guard_block_reason") or "none"),
             ("counts toward coverage", "yes" if s.get("counts_toward_coverage") else "no")]
    if deferral.get("boards"):
        rows.append(("deferred boards (cooldown expiry)",
                     ", ".join(f"{b['source']} until {b['next_eligible_at']}" if b.get("next_eligible_at") else str(b.get("source"))
                               for b in deferral["boards"])))
        rows.append(("deferral streak (consecutive runs)", deferral.get("streak")))
    logo = s.get("logo_enqueue") or {}
    cov = logo.get("coverage")
    cov_str = "n/a" if cov is None else (json.dumps(cov) if isinstance(cov, dict) else str(cov))
    rows += [
        ("company logos requested / enqueued / status", f"{logo.get('requested', 0)} / {logo.get('enqueued', 0)} / {logo.get('status', 'skipped')}"),
        ("company logo coverage", cov_str),
    ]
    guard = str(s.get("guard_block_reason") or "").split(":")[0]
    banner = (STUCK_BANNER if s["status"] == "failed" and deferral.get("reason")
              else NOOP_BANNER if s["status"] == "deferred_noop" or guard == "noop_deferred" else None)
    lines = [title, ""] + ([banner, ""] if banner else [])
    lines += ["| metric | value |", "|---|---|"] + [f"| {k} | {v} |" for k, v in rows]
    if s["failed_sources"]:
        heading = FAILED_HEADINGS.get(guard, "Failed sources (these saved nothing; see guard for the rest of the cohort)")
        lines += ["", f"**{heading}:**", ""]
        lines += [f"- `{f['source']}`: {f['error']}" for f in s["failed_sources"]]
    if s.get("per_source"):
        lines += ["", "| " + " | ".join(c.replace("_", " ") for c in PER_SOURCE_COLUMNS) + " |",
                  "|" + "---|" * len(PER_SOURCE_COLUMNS)]
        lines += ["| " + " | ".join(str(p.get(k) if p.get(k) is not None else "-") for k in PER_SOURCE_COLUMNS) + " |"
                  for p in s["per_source"]]
    if s.get("workday_boards"):
        lines += ["", "**Workday request measures (observed; unknown = not measured, never zero):**", "",
                  "| " + " | ".join(c.replace("_", " ") for c in WORKDAY_BOARD_COLUMNS) + " |",
                  "|" + "---|" * len(WORKDAY_BOARD_COLUMNS)]
        lines += ["| " + " | ".join(("-" if k == "deferred_reason" else "unknown") if b.get(k) is None else json.dumps(b[k]) if isinstance(b[k], (dict, list)) else str(b[k])
                                    for k in WORKDAY_BOARD_COLUMNS) + " |" for b in s["workday_boards"]]
    if s.get("duplicate_samples"):
        lines += ["", f"**Duplicate apply_url rows skipped ({s.get('duplicate_skipped', 0)}; existing job kept):**", ""]
        lines += [f"- `{r['source_key']}` [{r['stage']}] {r['reason']}" for r in s["duplicate_samples"]]
    if s.get("enrichment_warnings"):
        lines += ["", "**Pay detail warnings (rows withheld, affected board expiry skipped):**", ""]
        lines += [f"- `{w['source_id']}/{w['source_job_id']}`: {w['reason']}" for w in s["enrichment_warnings"]]
    if s.get("deferred_sources"):
        lines += ["", "**Deferred Workday boards (not attempted this run; not a success):**", ""]
        lines += [f"- `{d['source']}`: {d['reason']} (next eligible {d['next_eligible_at'] or 'next run'})" for d in s["deferred_sources"]]
    if s.get("rejected_samples"):
        lines += ["", f"**Rejected rows ({s.get('rejected', 0)}; not persisted, board expiry withheld):**", ""]
        lines += [f"- `{r['source_key']}` [{r['stage']}] {r['reason']}" for r in s["rejected_samples"]]
    return "\n".join(lines)


def annotations(s: dict[str, Any]) -> list[str]:
    out = [f"::error title=Ingestion source failed [{s['cohort']}]::{f['source']}: {f['error']}" for f in s.get("failed_sources") or []]
    out += [f"::error title=Ingestion write error [{s['cohort']}]::{e}" for e in s.get("write_errors") or []]
    out += [f"::error title=Ingestion row rejected [{s['cohort']}]::{r['source_key']}: {r['reason']}" for r in s.get("rejected_samples") or []]
    out += [f"::warning title=Ingestion pay detail unavailable [{s['cohort']}]::{w['source_id']}/{w['source_job_id']}: {w['reason']}; row withheld, board expiry skipped" for w in s.get("enrichment_warnings") or []]
    deferral = s.get("deferral") or {}
    boards = deferral.get("boards") or []
    named = ", ".join(f"{b['source']} (next eligible {b['next_eligible_at']})" if b.get("next_eligible_at") else str(b.get("source"))
                      for b in boards)
    if s["status"] == "deferred_noop":
        # The names and the cooldown expiry live here rather than only in the step log and the report artifact:
        # both of those need repo auth, and an annotation does not. A deferral nobody can name is a deferral
        # nobody can tell from a stuck one.
        out.append(f"::warning title=Ingestion no-op [{s['cohort']}]::every selected Workday board was deferred; nothing "
                   f"written. {len(boards)} board(s), each with its cooldown expiry: {named or 'none named'}")
    if s["status"] == "failed" and deferral.get("reason"):
        out.append(f"::error title=Ingestion deferral stuck [{s['cohort']}]::{deferral['reason']}; "
                   f"{len(boards)} board(s): {named or 'none named'}")
    if s["status"] == "no_report":
        out.append(f"::error title=Ingestion report missing [{s['cohort']}]::exit {s['exit_code']}")
    return out


def aggregate(summaries: list[dict[str, Any]], expected: list[str]) -> tuple[str, str]:
    """Three outcomes, never two (owner 25 Dec 2026).

    ok       - every expected cohort wrote. The only state that counts toward coverage.
    deferred - nothing failed and at least one cohort was legitimately deferred: not green, not red.
    failed   - any cohort failed or is missing. The only state that reddens the fire.
    """
    by_cohort = {s["cohort"]: s for s in summaries}
    states = {c: (by_cohort[c]["status"] if c in by_cohort else "missing") for c in expected}
    ok = [c for c, st in states.items() if st == "ok"]
    deferred = [c for c, st in states.items() if st == "deferred_noop"]
    failed = [c for c, st in states.items() if st not in ("ok", "deferred_noop")]
    overall = "ok" if len(ok) == len(expected) else ("deferred" if not failed else "failed")
    lines = [f"## Python ingestion overall: {overall.upper()}", "",
             "| cohort | result | counts toward coverage |", "|---|---|---|"]
    lines += [f"| {c} | {st} | {'yes' if st == 'ok' else 'no'} |" for c, st in states.items()]
    lines += ["", f"Coverage: {len(ok)} of {len(expected)} cohort(s) wrote"
                  + (f"; deferred: {', '.join(deferred)}" if deferred else "")
                  + (f"; failed: {', '.join(failed)}" if failed else "") + "."]
    return overall, "\n".join(lines)


def _write_summary(text: str) -> None:
    print(text)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(text + "\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("cohort")
    c.add_argument("--cohort", required=True)
    c.add_argument("--report", required=True)
    c.add_argument("--exit-code", default="")
    c.add_argument("--out", required=True)
    c.add_argument("--streak-file", default="",
                   help="JSON file carrying consecutive deferred runs per cohort, kept beside the cooldown state")
    a = sub.add_parser("aggregate")
    a.add_argument("--dir", required=True)
    a.add_argument("--expect", required=True)
    args = parser.parse_args(argv)

    if args.cmd == "cohort":
        try:
            report = json.loads(Path(args.report).read_text(encoding="utf-8"))
        except Exception:
            report = None
        streak_path = args.streak_file or None
        summary = cohort_summary(report, args.exit_code, args.cohort,
                                 prior_deferral_streak=read_streak(streak_path))
        Path(args.out).write_text(json.dumps(summary, indent=2), encoding="utf-8")
        write_streak(streak_path, int((summary.get("deferral") or {}).get("streak") or 0))
        for line in annotations(summary):
            print(line)
        _write_summary(render_cohort(summary))
        return 0

    summaries = []
    for path in sorted(Path(args.dir).rglob("python-ingest-summary-*.json")):
        try:
            summaries.append(json.loads(path.read_text(encoding="utf-8")))
        except Exception:
            continue
    expected = [x for x in args.expect.split(",") if x]
    overall, text = aggregate(summaries, expected)
    _write_summary(text)
    # ok and deferred both exit 0: a legitimate deferral is not a red fire. Only a failure reddens the run.
    return 0 if overall in ("ok", "deferred") else 1


if __name__ == "__main__":
    raise SystemExit(main())
