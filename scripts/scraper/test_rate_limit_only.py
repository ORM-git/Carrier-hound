"""Exit contract of scripts/scraper/rate_limit_only.py, driven through its command line.

The gate excuses a failed Workday run only when rate limiting is the whole story, so its exit code is the
decision a workflow acts on. Each case below runs `python -m scripts.scraper.rate_limit_only <report>` in a
subprocess against a small inline report, so a change to the exit codes or to the reason text fails here
rather than at merge time.

Covered: all-429 exits 0; 429 plus one 5xx exits 1 and names http_5xx; no failed sources exits 1;
malformed JSON exits 2; a missing file exits 2; a failed entry with no error_class exits 1 as unknown;
a write error alongside an otherwise all-429 set exits 1; a persistence failure exits 1.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
MODULE = "scripts.scraper.rate_limit_only"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", MODULE, *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )


def workday_report(*failed: dict[str, Any]) -> dict[str, Any]:
    """A run report shaped like run_ingestion.py writes it, with the given failed_sources entries."""
    return {
        "cohort": "workday",
        "workday": {"state_status": "degraded", "failed": len(failed), "persisted": 0},
        "db": {"persistence_failed": False, "write_errors": []},
        "failed_sources": list(failed),
    }


class RateLimitOnlyCliTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)

    def report_path(self, payload: Any, name: str = "python-ingest-workday.json") -> str:
        path = self.tmp / name
        path.write_text(json.dumps(payload), encoding="utf-8")
        return str(path)

    def output(self, result: subprocess.CompletedProcess[str]) -> str:
        return f"{result.stdout}\n{result.stderr}"

    def test_a_run_whose_failures_were_all_429s_is_excused(self) -> None:
        path = self.report_path(
            workday_report(
                {"source": "workday:acme:careers", "error": "HTTP 429", "error_class": "rate_limited_429"},
                {"source": "workday:globex:careers", "error": "HTTP 429", "error_class": "rate_limited_429"},
            )
        )
        result = run_cli(path)
        self.assertEqual(result.returncode, 0, self.output(result))
        self.assertIn("all rate limited", result.stdout)

    def test_a_429_alongside_one_5xx_keeps_the_run_failed_and_names_the_class(self) -> None:
        path = self.report_path(
            workday_report(
                {"source": "workday:acme:careers", "error": "HTTP 429", "error_class": "rate_limited_429"},
                {"source": "workday:globex:careers", "error": "HTTP 503", "error_class": "http_5xx"},
            )
        )
        result = run_cli(path)
        self.assertEqual(result.returncode, 1, self.output(result))
        self.assertIn("http_5xx", self.output(result))

    def test_a_run_with_no_failed_sources_stays_failed(self) -> None:
        result = run_cli(self.report_path(workday_report()))
        self.assertEqual(result.returncode, 1, self.output(result))
        self.assertIn("no failed sources", result.stdout)

    def test_malformed_json_exits_two(self) -> None:
        path = self.tmp / "python-ingest-workday.json"
        path.write_text('{"cohort": "workday", "failed_sources": [', encoding="utf-8")
        result = run_cli(str(path))
        self.assertEqual(result.returncode, 2, self.output(result))
        self.assertIn("cannot read report", self.output(result))

    def test_a_missing_report_exits_two(self) -> None:
        result = run_cli(str(self.tmp / "no-such-report.json"))
        self.assertEqual(result.returncode, 2, self.output(result))
        self.assertIn("cannot read report", self.output(result))

    def test_a_write_error_keeps_an_all_429_run_failed(self) -> None:
        report = workday_report(
            {"source": "workday:acme:careers", "error": "HTTP 429", "error_class": "rate_limited_429"},
        )
        report["db"]["write_errors"] = [{"source": "workday:acme:careers", "error": "duplicate key value"}]
        result = run_cli(self.report_path(report))
        self.assertEqual(result.returncode, 1, self.output(result))
        self.assertIn("write error", self.output(result))

    def test_a_persistence_failure_is_never_excused(self) -> None:
        report = workday_report(
            {"source": "workday:acme:careers", "error": "HTTP 429", "error_class": "rate_limited_429"},
        )
        report["db"]["persistence_failed"] = True
        result = run_cli(self.report_path(report))
        self.assertEqual(result.returncode, 1, self.output(result))
        self.assertIn("persistence failed", self.output(result))

    def test_a_failed_entry_with_no_error_class_is_not_excused_and_reads_as_unknown(self) -> None:
        path = self.report_path(
            workday_report(
                {"source": "workday:acme:careers", "error": "HTTP 429", "error_class": "rate_limited_429"},
                {"source": "workday:globex:careers", "error": "timed out"},
            )
        )
        result = run_cli(path)
        self.assertEqual(result.returncode, 1, self.output(result))
        self.assertIn("unknown", self.output(result))


if __name__ == "__main__":
    unittest.main()
