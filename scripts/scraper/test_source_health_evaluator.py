"""Offline tests for source_health_evaluator. State rows and the plan are SYNTHETIC; #937's and #973's own sample outputs
are used for the contract checks. No network, no DB, nothing sent."""

from __future__ import annotations

import ast
import copy
import json
from pathlib import Path

import pytest

from scripts.scraper import fetch_stats_aggregator as fsa
from scripts.scraper import source_health_evaluator as she

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "source_health"
NOW = "2026-12-01T06:00:00Z"


def read(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))


def rows():
    return read(F / "state_rows.json")["rows"]


@pytest.fixture()
def bundle():
    return she.evaluate(rows(), read(F / "shard_plan.json"), NOW)


def state(b, key):
    return b["sources"][key]["state"]


def test_1_healthy_stale_never_unknown(bundle):
    assert state(bundle, "greenhouse:fresh") == "healthy" and bundle["sources"]["greenhouse:fresh"]["ageHours"] == 6.0
    assert state(bundle, "greenhouse:edge") == "healthy"  # exactly 72h: inside the window
    assert state(bundle, "greenhouse:old2") == "stale"  # 72h01m: outside
    assert state(bundle, "greenhouse:old") == "stale"  # row source_id 'greenhouse:Old' matches case-insensitively
    assert state(bundle, "greenhouse:never") == "never_complete"
    assert bundle["sources"]["greenhouse:norow"] == {"provider": "greenhouse", "lastCompleteFetchAt": None, "ageHours": None,
                                                     "state": "unknown", "reason": "no_state_row", "hasStateRow": False}
    assert state(bundle, "greenhouse:future") == "unknown"  # after the caller clock
    assert state(bundle, "greenhouse:dup") == "unknown" and bundle["sources"]["greenhouse:dup"]["reason"] == "duplicate_state_rows"
    assert state(bundle, "workable:acme") == "unknown"  # unsampled provider: a timestamp alone proves nothing
    later = she.evaluate(rows(), read(F / "shard_plan.json"), "2026-12-04T00:00:01Z")
    assert state(later, "greenhouse:fresh") == "stale"  # the caller clock is the only clock


def test_2_single_response_never_healthy_or_stale(bundle):
    for key in ("ashby:alpha", "ashby:beta", "lever:gamma"):
        assert state(bundle, key) == "single_response_unverifiable"
    r = rows()
    for row in r:
        if row["source_id"] == "ashby:alpha":
            row["last_completeness_reason"] = "all_pages_ok_total_matches"  # a row cannot talk it into healthy
    for clock in (NOW, "2027-01-01T00:00:00Z"):
        b = she.evaluate(r, read(F / "shard_plan.json"), clock)
        assert state(b, "ashby:alpha") == "single_response_unverifiable"


def test_3_shard_flags(bundle):
    flags = {f["shard_id"]: f for f in bundle["shardFlags"]}
    assert set(flags) == {"greenhouse-002-bbbbbbbbbb", "greenhouse-003-cccccccccc", "ashby-001-dddddddddd", "workable-001-eeeeeeeeee"}
    assert flags["greenhouse-002-bbbbbbbbbb"] == {
        "shard_id": "greenhouse-002-bbbbbbbbbb", "provider": "greenhouse", "flag": "no_healthy_sources", "healthySources": 0,
        "sources": {"greenhouse:never": "never_complete", "greenhouse:norow": "unknown", "greenhouse:old2": "stale"}}
    assert flags["greenhouse-003-cccccccccc"]["flag"] == "unverifiable"  # all unknown is unverifiable, not healthy
    assert flags["workable-001-eeeeeeeeee"]["flag"] == "unverifiable"
    assert flags["ashby-001-dddddddddd"]["flag"] == "unverifiable"  # all single-response
    assert "greenhouse-001-aaaaaaaaaa" not in flags and "smartrecruiters-001-ffffffffff" not in flags


def test_3b_937_sample_plan_is_accepted():
    plan = read(F / "shard_plan_937_sample.json")  # #937's own CLI output for its fixtures
    b = she.evaluate([], plan, NOW)
    assert {f["shard_id"]: f["flag"] for f in b["shardFlags"]} == {
        "ashby-001-0c6be205bb": "unverifiable", "greenhouse-001-b5818514ef": "unverifiable"}  # no rows: unknown, never healthy
    with pytest.raises(ValueError):
        she.evaluate([], {**plan, "contract_version": "other"}, NOW)
    with pytest.raises(ValueError):
        she.evaluate([], {"contract_version": she.PLAN_CONTRACT, "shards": [{"board_keys": []}]}, NOW)


def test_4_window_echoed_from_declared_constant(bundle, monkeypatch):
    assert bundle["window"] == {"stalenessWindowHours": 72, "status": "PROPOSAL", "source": "declared constant"}
    monkeypatch.setattr(she, "STALENESS_WINDOW_HOURS", 1)
    b = she.evaluate(rows(), read(F / "shard_plan.json"), NOW)
    assert b["window"]["stalenessWindowHours"] == 1 and state(b, "greenhouse:fresh") == "stale"
    src = (HERE / "source_health_evaluator.py").read_text(encoding="utf-8")
    args = [ln for ln in src.splitlines() if "add_argument(" in ln]
    assert args and not any("window" in ln or "stale" in ln for ln in args)  # no CLI override
    assert src.count("STALENESS_WINDOW_HOURS =") == 1  # one declaration, read from nowhere else


def test_5_coverage_counts(bundle):
    assert bundle["coverage"] == {
        "plannedSources": 13, "plannedWithUsableRow": 9, "plannedMissingRow": 3, "plannedUnusableRow": 1,
        "missingRowSources": ["ashby:beta", "greenhouse:norow", "workable:norow"],
        "unplannedRowSources": ["lever:gamma"], "malformedRows": 1, "duplicateRowSources": ["greenhouse:dup"],
        "stateRowsSupplied": 13}
    assert sum(bundle["stateCounts"].values()) == len(bundle["sources"]) == 14


def test_973_bundle_feeds_evaluator(tmp_path):
    fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, tmp_path)
    stats = read(tmp_path / "fetch_stats_bundle.json")
    r = she.state_rows_from_stats(stats)
    plan = {"contract_version": she.PLAN_CONTRACT, "shards": [{"shard_id": "s1", "board_keys": sorted(stats["sources"])}]}
    b = she.evaluate(r, plan, NOW)
    assert state(b, "greenhouse:acme") == "healthy" and state(b, "smartrecruiters:acme") == "healthy"
    assert state(b, "ashby:acme") == state(b, "lever:acme") == "single_response_unverifiable"
    assert state(b, "workable:acme") == "unknown"
    with pytest.raises(ValueError):
        she.state_rows_from_stats({**stats, "contractVersion": "x"})


def test_6_not_imported_by_any_run_path_and_no_apply_path():
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "source_health_evaluator.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("source_health_evaluator" in n for n in names), py.name
    src = (HERE / "source_health_evaluator.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "collections", "pathlib", "typing", "scripts"}
    assert "alert_routing_dry_run" not in src and "fetch_evidence import" not in src
    for word in ("--apply", "def apply", "requests", "httpx", "urllib", "smtplib", "webhook", "supabase", "psycopg", "disable"):
        assert word not in src


def test_7_deterministic(tmp_path):
    shuffled = list(reversed(rows()))
    for o, r in (("o1", rows()), ("o2", shuffled)):
        she.run(r, F / "shard_plan.json", NOW, tmp_path / o)
    for f in ("source_health_bundle.json", "source_health_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["source_health_bundle.json", "source_health_summary.md"]


def test_8_negative_control(bundle):
    assert bundle["status"] == "DRY_RUN_ONLY" and bundle["contractVersion"] == "source-health-dry-run-v1"
    for flag in ("liveSourceHealth", "liveBaseline", "alert", "fired", "routed", "sent", "deliveryProof", "approvalEvidence", "productionEvidence"):
        assert bundle[flag] is False
    assert bundle["shardFlags"]  # flags exist, yet nothing above flips
    text = json.dumps(bundle)
    assert "severity" not in text and "would_notify" not in text  # not an alert record
    assert "Nothing fired, routed or sent" in she.summarize(bundle)


def test_cli_both_inputs(tmp_path, capsys):
    assert she.main(["--state-rows", str(F / "state_rows.json"), "--shard-plan", str(F / "shard_plan.json"),
                     "--now", NOW, "--out-dir", str(tmp_path / "a")]) == 0
    fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, tmp_path / "s")
    assert she.main(["--stats-bundle", str(tmp_path / "s" / "fetch_stats_bundle.json"), "--shard-plan", str(F / "shard_plan_937_sample.json"),
                     "--now", NOW, "--out-dir", str(tmp_path / "b")]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
