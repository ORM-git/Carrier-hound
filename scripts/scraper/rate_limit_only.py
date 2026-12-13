"""Report whether a Workday cohort run was throttled, and say so loudly.

Reporting only. The cohort decides its own result in run_ingestion.py: a board throttled by Workday is
deferred to its persisted cooldown and is listed in the report's "rate_limited_sources" instead of
"failed_sources", so it does not fail the cohort. A run that reached no board at all and wrote nothing
still exits 3, and a run with a real failure still exits 1, so this module's exit status is never what
makes a cohort green or red - it only decides whether to print the warning.

A report counts as rate-limited when it has "rate_limited_sources" entries and nothing else went wrong:
no persistence failure, no write errors, no rejected rows, no expiry failure. Reports written before
that key existed are read the old way: every entry of "failed_sources" carries error_class
"rate_limited_429".

The report is reports/python-ingest-<cohort>.json as scripts/scraper/run_ingestion.py writes it. Its
"workday" block holds counts only (state_status, selected, attempted, completed, failed, deferred,
persisted, request_cap, limits), so the error class comes from each entry of "failed_sources", which
run_ingestion.py fills with source, source_type, error and error_class.

Usage: python -m scripts.scraper.rate_limit_only <report.json>
Exit status describes the report, not the run: 0 all failures were 429s, 1 something else failed or
there was nothing to excuse, 2 the report could not be read.
"""

from __future__ import annotations

import json
import sys
from typing import Any

RATE_LIMITED = "rate_limited_429"


def _failed_entries(report: dict[str, Any]) -> list[dict[str, Any]]:
    failed = report.get("failed_sources")
    if not isinstance(failed, list):
        return []
    return [entry for entry in failed if isinstance(entry, dict)]


def rate_limited_only(report: dict[str, Any]) -> tuple[bool, str]:
    cohort = report.get("cohort")
    if cohort not in (None, "workday"):
        return False, f"cohort is {cohort!r}, not workday"

    db = report.get("db") if isinstance(report.get("db"), dict) else {}
    if db.get("persistence_failed"):
        return False, "persistence failed"
    write_errors = db.get("write_errors") or []
    if write_errors:
        return False, f"{len(write_errors)} write error(s) present"
    rejected_count = report.get("rejected_count")
    if rejected_count is None:
        rejected = report.get("rejected") or db.get("rejected") or []
        rejected_count = len(rejected) if isinstance(rejected, list) else 0
    if rejected_count:
        return False, f"{rejected_count} rejected row(s) present"

    expiry_reports = report.get("expiry_reports") if isinstance(report.get("expiry_reports"), list) else []
    failed_expiry = [e for e in expiry_reports if isinstance(e, dict) and e.get("status") == "failed"]
    if failed_expiry:
        return False, f"{len(failed_expiry)} expiry report(s) failed"

    throttled = report.get("rate_limited_sources")
    throttled = [e for e in throttled if isinstance(e, dict)] if isinstance(throttled, list) else []
    if throttled:
        return True, f"{len(throttled)} board(s) rate limited and deferred to their cooldown"

    failed = _failed_entries(report)
    if not failed:
        return False, "no failed sources to excuse"

    classes = {str(entry.get("error_class") or "unknown") for entry in failed}
    other = sorted(name for name in classes if name != RATE_LIMITED)
    if other:
        return False, f"{len(failed)} failed source(s), error classes: {', '.join(other[:3])}"
    return True, f"{len(failed)} failed source(s), all rate limited"


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python -m scripts.scraper.rate_limit_only <report.json>", file=sys.stderr)
        return 2
    try:
        with open(argv[1], encoding="utf-8") as handle:
            report = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"cannot read report: {exc}", file=sys.stderr)
        return 2
    if not isinstance(report, dict):
        print("cannot read report: not a JSON object", file=sys.stderr)
        return 2
    ok, reason = rate_limited_only(report)
    print(reason)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
