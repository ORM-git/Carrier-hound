"""Decide whether a Workday cohort run that exited 1 was only rate limited.

Exit 0 when every failed Workday board failed with error_class == "rate_limited_429" and
nothing else went wrong: no persistence failure, no write errors, no rejected rows, no
expiry failure. Any other error class, and any persistence problem, keeps the run failed.

Usage: python -m scripts.scraper.rate_limit_only <report.json>
"""

from __future__ import annotations

import json
import sys
from typing import Any

RATE_LIMITED = "rate_limited_429"


def _workday_block(report: dict[str, Any]) -> dict[str, Any]:
    workday = report.get("workday")
    return workday if isinstance(workday, dict) else {}


def rate_limited_only(report: dict[str, Any]) -> tuple[bool, str]:
    if report.get("cohort") not in (None, "workday"):
        return False, "cohort is not workday"

    db = report.get("db") if isinstance(report.get("db"), dict) else {}
    if db.get("persistence_failed") or db.get("write_errors") or db.get("rejected"):
        return False, "persistence or write errors present"
    if report.get("rejected") or report.get("errors"):
        return False, "rejected rows or runner errors present"
    expiry_reports = report.get("expiry_reports") if isinstance(report.get("expiry_reports"), list) else []
    if any(item.get("status") == "failed" for item in expiry_reports if isinstance(item, dict)):
        return False, "an expiry report failed"

    failed_sources = report.get("failed_sources") or []
    if not failed_sources:
        return False, "no failed sources to excuse"

    workday = _workday_block(report)
    boards = workday.get("boards") if isinstance(workday.get("boards"), list) else []
    by_source = {
        str(b.get("source")): str(b.get("error_class") or "")
        for b in boards
        if isinstance(b, dict) and b.get("source")
    }
    if not by_source:
        classes = workday.get("boards_by_error_class") if isinstance(workday.get("boards_by_error_class"), dict) else {}
        if set(classes) == {RATE_LIMITED}:
            return True, f"{sum(classes.values())} board(s) rate limited, nothing else failed"
        return False, "no per-board error classes to check"

    other = {
        str(name): by_source.get(str(name), "unknown")
        for name in failed_sources
        if by_source.get(str(name)) != RATE_LIMITED
    }
    if other:
        sample = ", ".join(f"{k}={v}" for k, v in sorted(other.items())[:3])
        return False, f"{len(other)} failed board(s) not rate limited: {sample}"
    return True, f"{len(failed_sources)} board(s) rate limited, nothing else failed"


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
    ok, reason = rate_limited_only(report)
    print(reason)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
