"""
Per-cohort ingestion reports and the honest aggregate (stdlib only, so CI needs no extra installs).

    python -m scripts.scraper.ingest_report cohort --cohort workday --report r.json --exit-code 1 --out s.json
    python -m scripts.scraper.ingest_report aggregate --dir reports --expect non-workday,workday

A cohort is "ok" only when the runner exited 0 with a parseable report. The aggregate is "ok" only when
every expected cohort is ok or a deferral no-op (which is reported as `deferred`, never as `ok`); a missing report
counts as failed, never as zero. Fetched jobs are not newly
added jobs: only persisted counts from a write run are confirmed writes, dry runs report projections.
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


def description_request_totals(sources: list[Any]) -> dict[str, Any] | None:
    """How the requests for postings' own pages ended, and which sources had failures. None when none was made."""
    asked = [(str(s.get("source")), s["description_requests"]) for s in sources
             if isinstance(s, dict) and isinstance(s.get("description_requests"), dict)]
    if not asked:
        return None
    return {**{name: sum(int(c.get(name) or 0) for _, c in asked) for name in ("ok", "empty", "failed")},
            "failed_by_source": {src: int(c["failed"]) for src, c in asked if c.get("failed")}}


def cohort_summary(report: dict[str, Any] | None, exit_code: str | int | None, cohort: str) -> dict[str, Any]:
    code = str(exit_code) if exit_code not in (None, "") else "n/a"
    if not isinstance(report, dict):
        return {"cohort": cohort, "status": "no_report", "exit_code": code}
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
    return {
        "cohort": cohort,
        # exit 3 or guard noop_deferred = deferred no-op (nothing written): explicitly not ok, so the aggregate is never green on it
        "status": ("deferred_noop" if code == "3" or (code == "0" and deferred_noop)
                   else "ok" if code == "0" else "failed"),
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
        "description_requests": description_request_totals(report.get("sources") or []),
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
NOOP_BANNER = "**No-op: every selected Workday board was deferred; nothing was written. Not a successful run.**"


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
    asked = s.get("description_requests")
    if asked:
        rows.append(("description requests: with text / with none / failed", f"{asked['ok']} / {asked['empty']} / {asked['failed']}"))
        if asked["failed_by_source"]:
            rows.append(("description requests failed, by source",
                         ", ".join(f"{src} {n}" for src, n in sorted(asked["failed_by_source"].items(), key=lambda x: (-x[1], x[0])))))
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
    rows += [("persistence failed", s["persistence_failed"]), ("guard", s.get("guard_block_reason") or "none")]
    logo = s.get("logo_enqueue") or {}
    cov = logo.get("coverage")
    cov_str = "n/a" if cov is None else (json.dumps(cov) if isinstance(cov, dict) else str(cov))
    rows += [
        ("company logos requested / enqueued / status", f"{logo.get('requested', 0)} / {logo.get('enqueued', 0)} / {logo.get('status', 'skipped')}"),
        ("company logo coverage", cov_str),
    ]
    guard = str(s.get("guard_block_reason") or "").split(":")[0]
    lines = [title, ""] + ([NOOP_BANNER, ""] if guard == "noop_deferred" else [])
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


def _annotation_text(text: str) -> str:
    """One workflow-command message: GitHub's own escapes, because a raw newline ends the command."""
    return text[:900].replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def stderr_reason(report_path: str | Path) -> str:
    """The runner's last words, from the stderr log the workflow writes beside the report. Empty when there is none."""
    path = Path(report_path)
    try:
        text = path.with_name(f"{path.stem}-stderr.log").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    # Lines that are workflow commands are annotations already.
    lines = [line.strip() for line in text.splitlines() if line.strip() and not line.startswith("::")]
    return " | ".join(lines[-3:])[-700:]


def failure_reason(s: dict[str, Any]) -> str:
    """Why this cohort is not green, in one line (row 358)."""
    parts = []
    failed = s.get("failed_sources") or []
    if failed:
        named = ", ".join(f"{f['source']} ({f['error'][:80]})" for f in failed[:5])
        parts.append(f"{len(failed)} source(s) failed: {named}" + (f" and {len(failed) - 5} more" if len(failed) > 5 else ""))
    if s.get("guard_block_reason"):
        parts.append(f"guard: {s['guard_block_reason']}")
    if s.get("persistence_failed"):
        parts.append("persistence failed")
    if s.get("failed_writes"):
        parts.append(f"{s['failed_writes']} write(s) failed")
    if s.get("rejected"):
        parts.append(f"{s['rejected']} row(s) rejected")
    if s.get("expiry_failures"):
        parts.append(f"expiry failed for {', '.join(s['expiry_failures'][:5])}")
    if s.get("stderr_reason"):
        parts.append(f"runner said: {s['stderr_reason']}")
    return "; ".join(parts) or "the report names no reason"


def annotations(s: dict[str, Any]) -> list[str]:
    """What the run page and the check-run annotations API carry. Both are readable without a token on a public repository;
    the job log and the step summary are not (row 358). GitHub keeps ten errors per step, so the whole reason goes first."""
    out = []
    if s["status"] in ("failed", "no_report"):
        out.append(f"::error title=Ingestion failed [{s['cohort']}] exit {s['exit_code']}::{_annotation_text(failure_reason(s))}")
    out += [f"::error title=Ingestion source failed [{s['cohort']}]::{f['source']}: {f['error']}" for f in s.get("failed_sources") or []]
    out += [f"::error title=Ingestion write error [{s['cohort']}]::{e}" for e in s.get("write_errors") or []]
    out += [f"::error title=Ingestion row rejected [{s['cohort']}]::{r['source_key']}: {r['reason']}" for r in s.get("rejected_samples") or []]
    out += [f"::warning title=Ingestion pay detail unavailable [{s['cohort']}]::{w['source_id']}/{w['source_job_id']}: {w['reason']}; row withheld, board expiry skipped" for w in s.get("enrichment_warnings") or []]
    if s["status"] == "deferred_noop":
        out.append(f"::warning title=Ingestion no-op [{s['cohort']}]::every selected Workday board was deferred; nothing written")
    if s["status"] == "no_report":
        out.append(f"::error title=Ingestion report missing [{s['cohort']}]::exit {s['exit_code']}")
    return out


def aggregate(summaries: list[dict[str, Any]], expected: list[str]) -> tuple[str, str]:
    by_cohort = {s["cohort"]: s for s in summaries}
    states = {c: (by_cohort[c]["status"] if c in by_cohort else "missing") for c in expected}
    ok = [c for c, st in states.items() if st == "ok"]
    # A cohort that withheld its writes because nothing was eligible is not a failure (28 Dec 2026, checklist row 555).
    #
    # python-ingest run 245: the workday cohort selected 74 boards, attempted the four that were out of cooldown, got
    # HTTP 429 on all four with no Retry-After, deferred the other 70, wrote nothing - as designed - and its guard
    # exited 3. The record layer said `warning` and the four boards were named; the workflow said "failed", the same
    # red as a crash, so the light that has to mean "the ingest is broken" was lit by a night the ingest worked.
    #
    # `deferred_noop` therefore stops counting as a failure here, and stays distinct from `ok`: the table still says
    # `deferred_noop` for the cohort, the heading still says DEFERRED_NOOP, and the annotation is still a warning. What
    # changes is that it no longer paints the run red. A cohort that genuinely failed - attempted boards, non-429
    # errors, truncated output, a missing report - is still a failure and still red.
    deferred = [c for c, st in states.items() if st == "deferred_noop"]
    failed = [c for c, st in states.items() if st not in ("ok", "deferred_noop")]
    if failed:
        overall = "degraded" if ok else "failed"
    elif deferred:
        overall = "deferred"
    else:
        overall = "ok"
    lines = [f"## Python ingestion overall: {overall.upper()}", "", "| cohort | result |", "|---|---|"]
    lines += [f"| {c} | {st} |" for c, st in states.items()]
    if deferred:
        lines += ["", f"Deferred no-op: {', '.join(deferred)} withheld every write because no board was eligible. "
                      "Nothing failed and nothing was written."]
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
    a = sub.add_parser("aggregate")
    a.add_argument("--dir", required=True)
    a.add_argument("--expect", required=True)
    args = parser.parse_args(argv)

    if args.cmd == "cohort":
        try:
            report = json.loads(Path(args.report).read_text(encoding="utf-8"))
        except Exception:
            report = None
        summary = cohort_summary(report, args.exit_code, args.cohort)
        if summary["status"] in ("failed", "no_report"):
            summary["stderr_reason"] = stderr_reason(args.report)
        Path(args.out).write_text(json.dumps(summary, indent=2), encoding="utf-8")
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
    if overall not in ("ok", "deferred"):
        states = {s.get("cohort"): s for s in summaries}
        reasons = [f"{c}: {failure_reason(states[c]) if c in states else 'no summary was uploaded'}"
                   for c in expected if c not in states or states[c]["status"] not in ("ok", "deferred_noop")]
        print(f"::error title=Python ingestion {overall}::{_annotation_text(' || '.join(reasons))}")
    # `deferred` is green on purpose: a deferral-only run is the cohort behaving as designed, not a broken ingest.
    return 0 if overall in ("ok", "deferred") else 1


if __name__ == "__main__":
    raise SystemExit(main())
