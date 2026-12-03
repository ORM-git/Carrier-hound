"""Fixture tests for scripts/analysis/alerts_sources.py (lives here so CI's `pytest scripts/scraper/` collects it) (offline; injected clock; no network)."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.analysis import alerts_sources as al  # noqa: E402

FIX = Path(__file__).resolve().parent.parent / "fixtures"
NOW = datetime(2026, 12, 3, 6, 0, tzinfo=timezone.utc)


def load(name: str) -> dict:
    return json.loads((FIX / f"alerts_sources_{name}.json").read_text(encoding="utf-8"))


def run(name: str) -> dict:
    return al.evaluate(load(name), NOW)


def assert_evidence_numeric(alert: dict) -> None:
    assert alert["type"] in al.ALERT_TYPES
    assert alert["source"]
    assert alert["evidence"], "alert without evidence"
    for k, v in alert["evidence"].items():
        assert isinstance(v, (int, float)) and not isinstance(v, bool), (k, v)
    assert alert["threshold"] == al.THRESHOLDS[alert["type"]]


def test_clean_fixture_emits_zero_alerts_and_ignores_future_run():
    out = run("clean")
    assert out["alerts"] == []
    assert out["latest_run_id"] == "r6"
    assert {"reason": "run_after_now", "run_id": "r7"} in out["skipped"]
    assert out["sent"] is False and out["wired"] is False


def test_source_silent_vs_own_baseline():
    out = run("silent")
    assert [(a["type"], a["source"]) for a in out["alerts"]] == [("source_silent", "greenhouse:acme")]
    a = out["alerts"][0]
    assert_evidence_numeric(a)
    assert a["evidence"]["latest_fetched"] == 3
    assert a["evidence"]["baseline_median_fetched"] == 102
    assert a["evidence"]["baseline_runs"] == 5
    assert a["evidence"]["ratio"] <= a["threshold"]["max_ratio"]


def test_duplicate_surge_vs_own_baseline():
    out = run("duplicate_surge")
    assert [(a["type"], a["source"]) for a in out["alerts"]] == [("duplicate_surge", "greenhouse:beta")]
    a = out["alerts"][0]
    assert_evidence_numeric(a)
    assert a["evidence"]["latest_duplicate_rate"] == 0.4
    assert a["evidence"]["latest_duplicate_rate"] >= a["threshold"]["multiplier"] * a["evidence"]["baseline_median_rate"]


def test_coverage_drop_boards_expected_vs_seen():
    out = run("coverage_drop")
    assert [(a["type"], a["source"]) for a in out["alerts"]] == [("coverage_drop", "lever")]
    a = out["alerts"][0]
    assert_evidence_numeric(a)
    assert (a["evidence"]["boards_expected"], a["evidence"]["boards_seen"]) == (3, 1)
    assert a["missing_boards"] == ["lever:delta", "lever:epsilon"]


def test_stale_but_listed():
    out = run("stale_but_listed")
    assert [(a["type"], a["source"]) for a in out["alerts"]] == [("stale_but_listed", "lever:gamma")]
    a = out["alerts"][0]
    assert_evidence_numeric(a)
    assert a["evidence"]["stale_listed_jobs"] == 1
    assert a["evidence"]["oldest_last_seen_age_hours"] == 102.0


def test_every_fixture_alert_has_evidence_numbers():
    for name in ("clean", "silent", "duplicate_surge", "coverage_drop", "stale_but_listed"):
        for a in run(name)["alerts"]:
            assert_evidence_numeric(a)


def test_alert_without_numeric_evidence_is_refused():
    with pytest.raises(ValueError, match="evidence not numeric"):
        al._alert("source_silent", "x", {"latest_fetched": None}, al.THRESHOLDS["source_silent"])


def test_now_is_injected_and_changes_result():
    # Same fixture, earlier clock: run r6 is in the future, so r5 becomes the latest run and the drop vanishes.
    out = al.evaluate(load("silent"), datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc))
    assert out["latest_run_id"] == "r5"
    assert out["alerts"] == []


def test_naive_now_and_wrong_contract_refused():
    with pytest.raises(ValueError):
        al.evaluate(load("clean"), datetime(2026, 12, 3, 6, 0))
    with pytest.raises(ValueError):
        al.evaluate({"contractVersion": "other"}, NOW)


def test_short_history_is_skipped_not_alerted():
    doc = load("silent")
    doc["runs"] = doc["runs"][-2:]
    out = al.evaluate(doc, NOW)
    assert out["alerts"] == []
    assert any(s["reason"] == "source_silent_no_baseline" for s in out["skipped"])


def test_source_does_not_read_wall_clock():
    src = Path(al.__file__).read_text(encoding="utf-8")
    for banned in ("datetime.now", "datetime.utcnow", "time.time(", "date.today"):
        assert banned not in src
