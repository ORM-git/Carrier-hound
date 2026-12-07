"""Offline tests for cadence_policy_simulator. Fixtures are a SYNTHETIC #973-shaped bundle and #973's own sample output.
No network, no DB, no schedule."""

from __future__ import annotations

import ast
import copy
import json
from pathlib import Path

import pytest

from scripts.scraper import cadence_policy_simulator as cps

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "cadence_policy"
NOW = "2026-12-01T06:00:00Z"


def load(name):
    return json.loads((F / name).read_text(encoding="utf-8"))


@pytest.fixture()
def stats():
    return load("stats_bundle_synthetic.json")


@pytest.fixture()
def cadence():
    return load("current_cadence.json")


def test_1_stable_streak_gets_bounded_proposal(stats, cadence):
    p = cps.simulate(stats, cadence, NOW)["proposals"]["greenhouse:stable"]
    assert (p["action"], p["currentIntervalMinutes"], p["proposedIntervalMinutes"], p["confidence"]) == ("decrease_cadence", 360, 720, "high")
    assert p["status"] == "PROPOSAL" and p["requiresOwnerApproval"] is True and p["vetoes"] == []
    assert p["reason"].startswith("seen count unchanged") and p["drivingStats"]["recentSeenDeltas"] == [0] * 5
    assert cps.FLOOR_MINUTES <= p["proposedIntervalMinutes"] <= cps.CAP_MINUTES
    churn = cps.simulate(stats, cadence, NOW)["proposals"]["smartrecruiters:churn"]
    assert churn["action"] == "increase_cadence" and churn["confidence"] == "medium"


def test_2_floor_and_cap_never_crossed(stats, cadence):
    b = cps.simulate(stats, cadence, NOW)["proposals"]
    assert b["smartrecruiters:churn"]["proposedIntervalMinutes"] == cps.FLOOR_MINUTES  # 90 // 2 = 45, clamped to 60
    cap = b["greenhouse:atcap"]
    assert (cap["action"], cap["proposedIntervalMinutes"]) == ("hold", cps.CAP_MINUTES) and "already at the cap" in cap["reason"]
    for minutes in (61, 1000, 1440):
        c = copy.deepcopy(cadence)
        c["sources"]["greenhouse:stable"]["intervalMinutes"] = minutes
        c["sources"]["smartrecruiters:churn"]["intervalMinutes"] = minutes
        for p in cps.simulate(stats, c, NOW)["proposals"].values():
            if p["action"] != "hold" or p["proposedIntervalMinutes"] != p["currentIntervalMinutes"]:
                assert cps.FLOOR_MINUTES <= p["proposedIntervalMinutes"] <= cps.CAP_MINUTES
    c = copy.deepcopy(cadence)
    c["sources"]["greenhouse:stable"]["intervalMinutes"] = 30  # current already outside bounds -> hold, never "fix" it
    p = cps.simulate(stats, c, NOW)["proposals"]["greenhouse:stable"]
    assert p["action"] == "hold" and "outside the proposed bounds" in p["reason"]


@pytest.mark.parametrize("key,code", [
    ("greenhouse:short", "short_history"),
    ("greenhouse:warned", "data_quality_warning"),
    ("greenhouse:broken", "incomplete_streak"),
    ("ashby:acme", "single_response_source"),
    ("workable:acme", "unknown_provider"),
])
def test_3_veto_cases_hold_with_named_reason(stats, cadence, key, code):
    b = cps.simulate(stats, cadence, NOW)
    p = b["proposals"][key]
    assert p["action"] == "hold" and p["proposedIntervalMinutes"] == p["currentIntervalMinutes"] and p["confidence"] == "none"
    assert code in [v["code"] for v in p["vetoes"]] and code in p["reason"] and key in b["vetoed"]


def test_3b_bundle_level_warning_vetoes_everything(stats, cadence):
    stats["dataQualityWarnings"].append({"kind": "missing_file", "source": None, "run": "r03", "window": None, "detail": "x"})
    ps = cps.simulate(stats, cadence, NOW)["proposals"].values()
    assert all(p["action"] == "hold" and "bundle_data_quality_warning" in p["reason"] for p in ps)


def test_3c_stale_and_future_evidence_hold(stats, cadence):
    assert "more than 2 current intervals" in cps.simulate(stats, cadence, NOW)["proposals"]["greenhouse:stale"]["reason"]
    p = cps.simulate(stats, cadence, "2026-12-01T05:00:00Z")["proposals"]["greenhouse:stable"]
    assert p["action"] == "hold" and "evidence_after_now" in p["reason"]


def test_4_conditional_headers_only_for_declared_etag_or_last_modified(stats, cadence):
    cg = cps.simulate(stats, cadence, NOW)["conditionalGet"]
    assert {n: r["wouldSendConditionalHeaders"] for n, r in cg.items()} == {
        "ashby": False, "greenhouse": True, "lever": True, "recruitee": False, "smartrecruiters": False, "workable": False}
    assert all(r["status"] == "PROPOSAL" for r in cg.values())
    s = copy.deepcopy(stats)
    s["capabilityRegistry"]["providers"]["greenhouse"]["sourceNote"] = None  # etag without a note never says yes
    assert cps.simulate(s, cadence, NOW)["conditionalGet"]["greenhouse"]["wouldSendConditionalHeaders"] is False
    s["capabilityRegistry"]["providers"]["greenhouse"]["conditionalGet"] = "maybe"
    with pytest.raises(ValueError):
        cps.simulate(s, cadence, NOW)
    real = cps.simulate(load("stats_bundle_973_sample.json"), cadence, NOW)["conditionalGet"]
    assert not any(r["wouldSendConditionalHeaders"] for r in real.values())  # #973's shipped registry is all unknown


def test_5_current_cadence_only_from_config(stats, cadence):
    del cadence["sources"]["greenhouse:stable"]
    with pytest.raises(cps.CadenceConfigError) as e:
        cps.simulate(stats, cadence, NOW)
    assert e.value.code == "missing_current_cadence" and "greenhouse:stable" in str(e.value)
    for bad in (0, -5, "360", None, True):
        c = load("current_cadence.json")
        c["sources"]["greenhouse:stable"]["intervalMinutes"] = bad
        with pytest.raises(cps.CadenceConfigError):
            cps.simulate(stats, c, NOW)
    with pytest.raises(cps.CadenceConfigError):
        cps.simulate(stats, {"sources": {}}, NOW)


def test_rejects_non_973_bundle(stats, cadence):
    stats["contractVersion"] = "something-else"
    with pytest.raises(ValueError):
        cps.simulate(stats, cadence, NOW)


def test_6_not_imported_by_any_run_path_and_no_apply_path():
    for py in HERE.glob("*.py"):
        # adaptive_cadence.py is the one flagged (ADAPTIVE_CADENCE, default off) caller that reuses propose();
        # test_adaptive_cadence pins it as the only importer and that it has no network/database code.
        if py.name.startswith("test_") or py.name in ("cadence_policy_simulator.py", "adaptive_cadence.py"):
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("cadence_policy_simulator" in n for n in names), py.name
    src = (HERE / "cadence_policy_simulator.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "pathlib", "typing", "scripts"}
    for word in ("--apply", "def apply", "requests", "httpx", "urllib", "supabase", "psycopg", "If-None-Match", "crontab"):
        assert word not in src


def test_7_deterministic(tmp_path):
    for o in ("o1", "o2"):
        cps.run(F / "stats_bundle_synthetic.json", F / "current_cadence.json", NOW, tmp_path / o)
    for f in ("cadence_policy_bundle.json", "cadence_policy_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["cadence_policy_bundle.json", "cadence_policy_summary.md"]


def test_8_negative_control(stats, cadence):
    b = cps.simulate(stats, cadence, NOW)
    assert b["status"] == "DRY_RUN_ONLY" and b["contractVersion"] == "cadence-policy-dry-run-v1" and b["bounds"]["status"] == "PROPOSAL"
    for flag in ("applied", "scheduleChange", "livePersistence", "expiryInput", "approvalEvidence", "productionEvidence"):
        assert b[flag] is False
    assert any(p["action"] != "hold" for p in b["proposals"].values())  # real proposals exist, flags stay false
    assert all(p["status"] == "PROPOSAL" and p["requiresOwnerApproval"] for p in b["proposals"].values())
    assert "Nothing was applied or scheduled" in cps.summarize(b)


def test_973_sample_bundle_holds_everything(cadence):
    b = cps.simulate(load("stats_bundle_973_sample.json"), cadence, NOW)
    assert all(p["action"] == "hold" for p in b["proposals"].values())  # 5 fixture runs < N
    assert b["proposals"]["smartrecruiters:acme"]["vetoes"][-1]["code"] == "data_quality_warning"


def test_973_integration_bundle_feeds_simulator(tmp_path, cadence):
    """#973 is an unmerged Draft: runs only where fetch_stats_aggregator is importable (local merge)."""
    fsa = pytest.importorskip("scripts.scraper.fetch_stats_aggregator")
    fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, tmp_path)
    fresh = json.loads((tmp_path / "fetch_stats_bundle.json").read_text(encoding="utf-8"))
    assert fresh == load("stats_bundle_973_sample.json"), "committed #973 sample is stale"
    assert set(cps.simulate(fresh, cadence, NOW)["proposals"]) == set(fresh["sources"])


def test_cli(tmp_path, capsys):
    assert cps.main(["--stats", str(F / "stats_bundle_synthetic.json"), "--cadence", str(F / "current_cadence.json"),
                     "--now", NOW, "--out-dir", str(tmp_path)]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
