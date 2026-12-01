"""Offline tests for source_health_evaluator. Evidence rows (20261201d job_fetch_evidence columns) and the plan are
SYNTHETIC; #937's and #973's own sample outputs are used for the contract checks. No network, no DB, nothing sent."""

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
    return read(F / "job_fetch_evidence_rows.json")["rows"]


def ev(r, clock=NOW):
    summaries, malformed = she.summaries_from_evidence(r)
    return she.evaluate(summaries, read(F / "shard_plan.json"), clock, malformed)


@pytest.fixture()
def bundle():
    return ev(rows())


def state(b, key):
    return b["sources"][key]["state"]


def test_1_healthy_stale_never_unknown(bundle):
    assert state(bundle, "greenhouse:fresh") == "healthy" and bundle["sources"]["greenhouse:fresh"]["ageHours"] == 6.0
    assert state(bundle, "greenhouse:edge") == "healthy"  # exactly 72h: inside the window
    assert state(bundle, "greenhouse:old2") == "stale"  # 72h01m: outside
    assert state(bundle, "greenhouse:old") == "stale"  # board 'Old' matches case-insensitively
    fresh = bundle["sources"]["greenhouse:fresh"]  # a later incomplete fetch does not erase the earlier complete one
    assert (fresh["lastCompleteFetchAt"], fresh["latestFetchAt"], fresh["latestReason"], fresh["evidenceRows"]) == (
        "2026-12-01T00:00:00Z", "2026-12-01T05:00:00Z", "page_error", 2)
    assert state(bundle, "greenhouse:never") == "never_complete"  # only incomplete rows
    assert state(bundle, "greenhouse:inconsistent") == "never_complete"  # complete=true but not a provider-proven reason
    assert bundle["sources"]["greenhouse:norow"] == {"provider": "greenhouse", "evidenceRows": 0, "lastCompleteFetchAt": None,
                                                     "ageHours": None, "latestFetchAt": None, "latestReason": None,
                                                     "state": "unknown", "reason": "no_evidence_rows"}
    assert state(bundle, "greenhouse:future") == "unknown"  # after the caller clock
    assert state(bundle, "workable:acme") == "unknown"  # unsampled provider: its rows prove nothing
    later = ev(rows(), "2026-12-04T00:00:01Z")
    assert state(later, "greenhouse:fresh") == "stale"  # the caller clock is the only clock


def test_2_single_response_never_healthy_or_stale(bundle):
    for key in ("ashby:alpha", "ashby:beta", "lever:gamma"):
        assert state(bundle, key) == "single_response_unverifiable"
    r = rows()
    for row in r:
        if row["board"] == "alpha":
            row["completeness_reason"] = "all_pages_ok_total_matches"  # a row cannot talk it into healthy
    for clock in (NOW, "2027-01-01T00:00:00Z"):
        b = ev(r, clock)
        assert state(b, "ashby:alpha") == "single_response_unverifiable"


def test_3_shard_flags(bundle):
    flags = {f["shard_id"]: f for f in bundle["shardFlags"]}
    assert set(flags) == {"greenhouse-002-bbbbbbbbbb", "greenhouse-003-cccccccccc", "ashby-001-dddddddddd", "workable-001-eeeeeeeeee"}
    assert flags["greenhouse-002-bbbbbbbbbb"] == {
        "shard_id": "greenhouse-002-bbbbbbbbbb", "provider": "greenhouse", "flag": "no_healthy_sources", "healthySources": 0,
        "sources": {"greenhouse:inconsistent": "never_complete", "greenhouse:never": "never_complete",
                    "greenhouse:norow": "unknown", "greenhouse:old2": "stale"}}
    assert flags["greenhouse-003-cccccccccc"]["flag"] == "unverifiable"  # all unknown is unverifiable, not healthy
    assert flags["workable-001-eeeeeeeeee"]["flag"] == "unverifiable"
    assert flags["ashby-001-dddddddddd"]["flag"] == "unverifiable"  # all single-response
    assert "greenhouse-001-aaaaaaaaaa" not in flags and "smartrecruiters-001-ffffffffff" not in flags


def test_3b_937_sample_plan_is_accepted():
    plan = read(F / "shard_plan_937_sample.json")  # #937's own CLI output for its fixtures
    b = she.evaluate({}, plan, NOW)
    assert {f["shard_id"]: f["flag"] for f in b["shardFlags"]} == {
        "ashby-001-0c6be205bb": "unverifiable", "greenhouse-001-b5818514ef": "unverifiable"}  # no rows: unknown, never healthy
    with pytest.raises(ValueError):
        she.evaluate({}, {**plan, "contract_version": "other"}, NOW)
    with pytest.raises(ValueError):
        she.evaluate({}, {"contract_version": she.PLAN_CONTRACT, "shards": [{"board_keys": []}]}, NOW)


def test_4_window_echoed_from_declared_constant(bundle, monkeypatch):
    assert bundle["window"] == {"stalenessWindowHours": 72, "status": "PROPOSAL", "source": "declared constant"}
    monkeypatch.setattr(she, "STALENESS_WINDOW_HOURS", 1)
    b = ev(rows())
    assert b["window"]["stalenessWindowHours"] == 1 and state(b, "greenhouse:fresh") == "stale"
    src = (HERE / "source_health_evaluator.py").read_text(encoding="utf-8")
    args = [ln for ln in src.splitlines() if "add_argument(" in ln]
    assert args and not any("window" in ln or "stale" in ln for ln in args)  # no CLI override
    assert src.count("STALENESS_WINDOW_HOURS =") == 1  # one declaration, read from nowhere else


def test_5_coverage_counts(bundle):
    assert bundle["coverage"] == {
        "plannedSources": 14, "plannedWithEvidence": 10, "plannedMissingEvidence": 4,
        "missingEvidenceSources": ["ashby:beta", "greenhouse:norow", "greenhouse:norow2", "workable:norow"],
        "unplannedEvidenceSources": ["lever:gamma"], "evidenceRowsUsed": 14, "malformedRows": 2,
        "malformedDetail": ["row 14: board_not_bare_token", "row 15: finished_at"]}
    assert sum(bundle["stateCounts"].values()) == len(bundle["sources"]) == 15


def test_reads_only_20261201d_columns_never_source_fetch_state(bundle):
    assert bundle["input"]["columnsRead"] == ["source", "board", "finished_at", "complete", "completeness_reason"]
    mig = (HERE.parent.parent / "docs" / "proposed" / "executable" / "20261201d_job_fetch_evidence.sql").read_text(encoding="utf-8")
    create = mig.split("CREATE TABLE IF NOT EXISTS public.job_fetch_evidence (", 1)[1].split(");", 1)[0]
    declared = {line.split()[0] for line in create.splitlines() if line.strip() and not line.strip().startswith("CHECK")}
    assert set(she.EVIDENCE_COLUMNS) <= declared  # every column read is in the migration's CREATE TABLE
    validator_row = {"source_key": "greenhouse:fresh", "etag": "W/1", "last_modified": "x", "job_keys": ["a"], "fetched_at": NOW}
    summaries, malformed = she.summaries_from_evidence([validator_row])
    assert summaries == {} and len(malformed) == 1  # a source_fetch_state row is never read as health
    r = rows()
    r[0]["complete"] = "true"  # string, not boolean
    assert "complete_not_boolean" in " ".join(she.summaries_from_evidence(r)[1])


def test_973_bundle_feeds_evaluator(tmp_path):
    fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, tmp_path)
    stats = read(tmp_path / "fetch_stats_bundle.json")
    plan = {"contract_version": she.PLAN_CONTRACT, "shards": [{"shard_id": "s1", "board_keys": sorted(stats["sources"])}]}
    b = she.evaluate(she.summaries_from_stats(stats), plan, NOW, input_kind="stats_bundle")
    assert b["input"]["kind"] == "stats_bundle"
    assert state(b, "greenhouse:acme") == "healthy" and state(b, "smartrecruiters:acme") == "healthy"
    assert state(b, "ashby:acme") == state(b, "lever:acme") == "single_response_unverifiable"
    assert state(b, "workable:acme") == "unknown"
    with pytest.raises(ValueError):
        she.summaries_from_stats({**stats, "contractVersion": "x"})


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
    for o, r in (("o1", rows()), ("o2", list(reversed(rows())))):
        summaries, _ = she.summaries_from_evidence(r)
        she.run(summaries, F / "shard_plan.json", NOW, tmp_path / o)
    for f in ("source_health_bundle.json", "source_health_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["source_health_bundle.json", "source_health_summary.md"]


def test_8_negative_control(bundle):
    assert bundle["status"] == "DRY_RUN_ONLY" and bundle["contractVersion"] == "source-health-dry-run-v2"
    for flag in ("liveSourceHealth", "liveBaseline", "alert", "fired", "routed", "sent", "deliveryProof", "approvalEvidence", "productionEvidence"):
        assert bundle[flag] is False
    assert bundle["shardFlags"]  # flags exist, yet nothing above flips
    text = json.dumps(bundle)
    assert "severity" not in text and "would_notify" not in text  # not an alert record
    assert "Nothing fired, routed or sent" in she.summarize(bundle)


def test_cli_both_inputs(tmp_path, capsys):
    assert she.main(["--evidence-rows", str(F / "job_fetch_evidence_rows.json"), "--shard-plan", str(F / "shard_plan.json"),
                     "--now", NOW, "--out-dir", str(tmp_path / "a")]) == 0
    fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, tmp_path / "s")
    assert she.main(["--stats-bundle", str(tmp_path / "s" / "fetch_stats_bundle.json"), "--shard-plan", str(F / "shard_plan_937_sample.json"),
                     "--now", NOW, "--out-dir", str(tmp_path / "b")]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
