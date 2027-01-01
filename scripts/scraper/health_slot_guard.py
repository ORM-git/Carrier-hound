"""health_slot_guard.py - skip a source-health fire whose slot has already been served.

Why this exists (1 Jan 2027). `source-health-cron.yml` declares two fires a day, 04:30 and 12:30 UTC,
and GitHub delivers every one of them 5 to 10 hours late: fourteen fires in the seven days to 1 Jan, all
fourteen present, every one hours late, with the 04:30 fire arriving between 11:13Z and 13:36Z. So the
health verdict was always hours old by the time it landed.

The fix is a worker tick that dispatches the workflow on time. This guard is the half that makes the
dispatched fire and GitHub's late delivery of the same fire coexist: without it, once the dispatcher is
live each slot would run twice - once at 04:30 on the dispatch, once at ~12:09 when GitHub finally
delivers its copy - doubling the reads and the chance of a duplicate alert mail.

It is a NO-OP until the dispatcher is deployed: today each slot's first run is admitted and GitHub's
late delivery is a different slot's first run, so the two runs a day stay two runs a day.

A slot is the interval between two declared fires: [04:30, 12:30) and [12:30, 04:30 next day). A fire
whose slot already has a completed run skips; the first fire in an unserved slot is always admitted.
A run that failed still serves its slot: the slot's question is "did we check recently", not "did the
check pass", and the checker mails on failure by itself.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

WORKFLOW_FILE = "source-health-cron.yml"

# The two declared fires, UTC. Kept in step with the `on: schedule:` block by test_health_slot_guard.py.
SLOT_TIMES_UTC: Tuple[Tuple[int, int], ...] = ((4, 30), (12, 30))


def current_slot_start(now: datetime) -> datetime:
    """The most recent declared fire at or before `now`, in UTC."""
    now = now.astimezone(timezone.utc)
    candidates: List[datetime] = []
    for day_offset in (0, -1):
        day = (now + timedelta(days=day_offset)).date()
        for hour, minute in SLOT_TIMES_UTC:
            candidate = datetime(day.year, day.month, day.day, hour, minute, tzinfo=timezone.utc)
            if candidate <= now:
                candidates.append(candidate)
    return max(candidates)


def parse_iso8601(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    except Exception:
        return None


def slot_already_served(
    runs: List[Dict[str, Any]],
    slot_start: datetime,
    current_run_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """The run that already served this slot, or None.

    The current run is excluded: a re-run of a failed check has the same run id, and excluding it is what
    lets a person re-run without tripping over their own run.
    """
    for run in runs:
        run_id = str(run.get("id") or "")
        if current_run_id and run_id == str(current_run_id):
            continue
        created = parse_iso8601(run.get("created_at"))
        if created is None or created < slot_start:
            continue
        if run.get("status") != "completed":
            continue
        return run
    return None


def fetch_runs(repo: str, token: str, api_url: str, per_page: int = 10) -> List[Dict[str, Any]]:
    url = f"{api_url.rstrip('/')}/repos/{repo}/actions/workflows/{WORKFLOW_FILE}/runs?branch=main&per_page={per_page}"
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "User-Agent": "source-health-slot-guard",
        },
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        if response.status != 200:
            raise RuntimeError(f"GitHub API returned HTTP {response.status}")
        body = json.loads(response.read().decode("utf-8"))
    runs = body.get("workflow_runs")
    if not isinstance(runs, list):
        raise RuntimeError("malformed runs response: no workflow_runs list")
    return runs


def main() -> int:
    output_path = os.environ.get("GITHUB_OUTPUT")
    force = os.environ.get("FORCE", "false").strip().lower() in ("true", "1", "yes")
    current_run_id = os.environ.get("GITHUB_RUN_ID", "").strip() or None
    repo = os.environ.get("GITHUB_REPOSITORY", "").strip()
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com").strip()

    def write_output(skip: bool, reason: str) -> None:
        if output_path and os.path.exists(output_path):
            with open(output_path, "a", encoding="utf-8") as handle:
                handle.write(f"skip={'true' if skip else 'false'}\n")
                handle.write(f"reason={reason.replace(chr(10), ' ')}\n")
        print(f"[Slot Guard] skip={'true' if skip else 'false'} reason={reason}")
        if skip:
            print(f"::notice title=Slot already served::{reason}")

    now = datetime.now(timezone.utc)
    slot_start = current_slot_start(now)
    stamp = slot_start.strftime("%Y-%m-%dT%H:%M:%SZ")

    if force:
        write_output(False, "Forced run; the slot test was not applied.")
        return 0

    if not repo or not token:
        # Fail OPEN: this is a health monitor, and a broken guard must not be the thing that silences it.
        write_output(False, "Fail-open: no GITHUB_TOKEN or GITHUB_REPOSITORY; the slot test was not applied.")
        return 0

    try:
        runs = fetch_runs(repo, token, api_url)
    except Exception as error:  # noqa: BLE001 - any failure here is a reason to run, not to skip
        write_output(False, f"Fail-open: could not read run history ({error}); the slot test was not applied.")
        return 0

    served_by = slot_already_served(runs, slot_start, current_run_id)
    if served_by is not None:
        write_output(
            True,
            f"slot {stamp} already served by run {served_by.get('id')} "
            f"({served_by.get('event', 'unknown')}, created {served_by.get('created_at')})",
        )
        return 0

    write_output(False, f"slot {stamp} has no completed run yet; this fire runs the check.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
