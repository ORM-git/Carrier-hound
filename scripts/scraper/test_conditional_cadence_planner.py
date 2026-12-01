"""Offline tests for conditional_cadence_planner (row 81 offline planner). Fixtures: SYNTHETIC capability and policy
files, a SYNTHETIC #973-shaped stats bundle, the #981 evaluator's output over it, and hand-derived expected.json.
No network, no DB, no request, no schedule."""

from __future__ import annotations

import ast
import copy
import json
import re
import tempfile
from pathlib import Path

import pytest

from scripts.scraper import conditional_cadence_planner as ccp
from scripts.scraper import fetch_stats_aggregator as fsa
from scripts.scraper import offline_fetch_evidence as ofe

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "conditional_cadence"
NOW = "2026-12-01T06:00:00Z"
NAMES = {"capabilities": "capabilities.json", "stats": "stats_bundle.json", "health": "source_health_bundle.json", "policy": "policy.json"}
EXPECTED = json.loads((F / "expected.json").read_text(encoding="utf-8"))["sources"]


def docs():
    return {k: json.loads((F / v).read_text(encoding="utf-8")) for k, v in NAMES.items()}


def run_plan(d=None, now=NOW, plan=ccp.plan):
    d = d or docs()
    return plan(d["capabilities"], d["stats"], d["health"], d["policy"], now)


def check_expected(b):
    got = {k: {"action": s["action"], "recommended": s["recommendedIntervalMinutes"], "evidenceStatus": s["evidenceStatus"],
               "eligibility": s["conditionalGet"]["eligibility"]} for k, s in b["sources"].items()}
    assert got == {k: {f: v[f] for f in ("action", "recommended", "evidenceStatus", "eligibility")} for k, v in EXPECTED.items()}


@pytest.fixture()
def bundle():
    return run_plan()


def test_1_eligibility_matches_capability_fixture(bundle):
    caps = docs()["capabilities"]["providers"]
    for key, s in bundle["sources"].items():
        provider = key.split(":", 1)[0]
        want = {"supported": "eligible", "unsupported": "unsupported"}.get((caps.get(provider) or {}).get("conditionalGet"), "unknown")
        assert s["conditionalGet"]["eligibility"] == want, key
    assert bundle["sources"]["workable:w1"]["conditionalGet"] == {"conditionalGet": "unknown", "eligibility": "unknown",
                                                                  "declared": False, "sourceNote": None}
    assert bundle["sources"]["ashby:a1"]["conditionalGet"]["eligibility"] == "unknown"  # declared unknown is never eligible
    d = docs()
    d["capabilities"]["providers"] = {}
    assert {s["conditionalGet"]["eligibility"] for s in run_plan(d)["sources"].values()} == {"unknown"}


def test_2_each_policy_rule_fires_on_documented_evidence(bundle):
    check_expected(bundle)
    s = bundle["sources"]
    assert s["greenhouse:clean"]["action"] == "decrease_interval"            # clean streak
    assert s["greenhouse:failing"]["action"] == "increase_interval"          # failure streak
    assert s["greenhouse:empty"]["action"] == "increase_interval"            # empty runs
    assert s["greenhouse:atmin"]["recommendedIntervalMinutes"] == 60 and "minIntervalMinutes" in s["greenhouse:atmin"]["reason"]
    assert s["greenhouse:atmax"]["recommendedIntervalMinutes"] == 1440 and "maxIntervalMinutes" in s["greenhouse:atmax"]["reason"]
    assert s["greenhouse:short"]["evidenceStatus"] == "insufficient_evidence" and s["greenhouse:short"]["action"] == "hold"
    assert s["greenhouse:dead"]["action"] == "pause_with_reason"
    for k, v in s.items():
        assert ccp.check_policy(docs()["policy"])["minIntervalMinutes"] <= v["recommendedIntervalMinutes"] <= 1440 or v["action"] == "hold"


def test_2b_cooldown_blocks_a_decrease():
    d = docs()
    h = d["health"]["sources"]["greenhouse:clean"]
    h.update(latestFetchAt="2026-12-01T04:30:00Z", latestReason="page_error")  # 90 min before the clock
    r = run_plan(d)["sources"]["greenhouse:clean"]
    assert r["action"] == "hold" and "cooldownMinutesAfterFailure" in r["reason"]
    h.update(latestFetchAt="2026-12-01T01:00:00Z")  # 300 min ago, past the 240 min cooldown
    assert run_plan(d)["sources"]["greenhouse:clean"]["action"] == "decrease_interval"


def test_2c_insufficient_history_never_gets_a_default_change():
    d = docs()
    for key, s in d["stats"]["sources"].items():
        s["fetchCount"] = 2
    assert all(s["action"] == "hold" and s["evidenceStatus"] == "insufficient_evidence" for s in run_plan(d)["sources"].values())
    d = docs()
    del d["health"]["sources"]["greenhouse:clean"]
    r = run_plan(d)["sources"]["greenhouse:clean"]
    assert r["evidenceStatus"] == "insufficient_evidence" and r["evidence"]["health"] is None
    d = docs()
    del d["policy"]["currentIntervals"]["greenhouse:clean"]
    with pytest.raises(ValueError, match="never defaulted"):
        run_plan(d)


def test_3_every_recommendation_echoes_its_evidence(bundle):
    d = docs()
    for key, s in bundle["sources"].items():
        ev = s["evidence"]
        assert ev["stats"]["path"] == f"stats.sources[{key!r}]" and ev["health"]["path"] == f"health.sources[{key!r}]"
        for f in ("fetchCount", "completeCount", "incompleteCount", "currentCompleteStreak", "completenessReasons", "lastCompleteFetch"):
            assert ev["stats"][f] == d["stats"]["sources"][key][f], (key, f)
        assert ev["health"]["state"] == d["health"]["sources"][key]["state"]
    assert bundle["sources"]["greenhouse:warned"]["evidence"]["dataQualityWarnings"][0]["kind"] == "missing_window"
    assert bundle["sources"]["greenhouse:clean"]["evidence"]["dataQualityWarnings"] == []


def test_4_fixture_clock_drives_all_time_math(bundle, monkeypatch):
    class NoWallClock(ofe.datetime):
        @classmethod
        def now(cls, tz=None):
            raise AssertionError("wall clock read")
        utcnow = today = now
    import time
    monkeypatch.setattr(ofe, "datetime", NoWallClock)
    monkeypatch.setattr(time, "time", lambda: (_ for _ in ()).throw(AssertionError("wall clock read")))
    assert run_plan() == bundle
    later = run_plan(now="2026-12-01T18:30:00Z")  # clean's last complete (05:00) is now 810 min old
    assert later["sources"]["greenhouse:clean"]["action"] == "hold" and "810 min old" in later["sources"]["greenhouse:clean"]["reason"]
    src = (HERE / "conditional_cadence_planner.py").read_text(encoding="utf-8")
    assert not re.search(r"\.now\(|utcnow|time\.time|date\.today", src)


@pytest.mark.parametrize("name,mutate", [
    ("capabilities", lambda d: d.pop("contractVersion")),
    ("capabilities", lambda d: d["providers"]["greenhouse"].update(conditionalGet="yes")),
    ("capabilities", lambda d: d["providers"]["greenhouse"].update(sourceNote=None)),  # supported without a note
    ("stats", lambda d: d.update(contractVersion="fetch-stats-offline-v0")),
    ("stats", lambda d: d.update(productionEvidence=True)),
    ("health", lambda d: d.update(contractVersion="source-health-dry-run-v1")),
    ("health", lambda d: d.update(liveSourceHealth=True)),
    ("policy", lambda d: d.pop("contractVersion")),
    ("policy", lambda d: d.update(status="POLICY")),
    ("policy", lambda d: d.update(liveFetch=True)),
    ("policy", lambda d: d.pop("cleanStreakForDecrease")),
    ("policy", lambda d: d.update(minIntervalMinutes=2000)),
    ("policy", lambda d: d.update(stepFactor=1)),
])
def test_5_malformed_or_live_looking_input_rejected(name, mutate):
    d = docs()
    mutate(d[name])
    with pytest.raises(ValueError):
        run_plan(d)


def test_fixture_shapes_match_973_and_981():
    with tempfile.TemporaryDirectory() as tmp:
        fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, Path(tmp))
        real = json.loads((Path(tmp) / "fetch_stats_bundle.json").read_text(encoding="utf-8"))
    keys = set(next(iter(real["sources"].values())))
    assert all(set(s) == keys for s in docs()["stats"]["sources"].values())
    h = docs()["health"]
    assert h["contractVersion"] == "source-health-dry-run-v2" and set(h["sources"]) == set(docs()["stats"]["sources"])


def _strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _strings(v)


def test_6_negative_controls_and_import_graph(bundle):
    for flag in ("liveFetch", "conditionalGetSent", "scheduleChanged", "workflowEdited", "applied", "productionEvidence"):
        assert bundle[flag] is False
    assert bundle["evidenceBasis"] == "fixture-derived; not production evidence" and bundle["status"] == "DRY_RUN_ONLY"
    banned = re.compile(r"\b(changed|applied|sent|enabled)\b", re.I)
    for s in list(_strings(bundle)) + [ccp.summarize(bundle)]:
        assert not banned.search(s), s
    src = (HERE / "conditional_cadence_planner.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "pathlib", "typing", "scripts"}
    for word in ("smtplib", "webhook", "requests", "httpx", "urllib", "supabase", "psycopg", "If-None-Match"):
        assert word not in src
    flags = [n.args[0].value for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add_argument"
             and n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str)]
    assert flags and not any("apply" in f or "disable" in f for f in flags + list(ccp.CONTRACTS))
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "conditional_cadence_planner.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("conditional_cadence_planner" in n for n in names), py.name


@pytest.mark.parametrize("marker,old,new", [
    ("# rule: clean streak", 's["currentCompleteStreak"] >= p["cleanStreakForDecrease"]', "True"),   # zero clean fetches needed
    ("# rule: failure streak", 's["currentCompleteStreak"] == 0 and s["incompleteCount"] >= p["failuresForIncrease"]', "False"),
    ("# rule: pause", 's["completeCount"] == 0 and s["incompleteCount"] >= p["pauseAfterFailures"]', "False"),
    ("target = min(hi, current * step)", "min(hi, current * step)", "current * step"),               # max bound dropped
    ('if s["fetchCount"] < p["minFetchHistory"]:', 's["fetchCount"] < p["minFetchHistory"]', "False"),  # history check dropped
])
def test_7_mutation_weakening_a_policy_rule_fails(marker, old, new):
    src = (HERE / "conditional_cadence_planner.py").read_text(encoding="utf-8")
    lines = src.splitlines()
    idx = [i for i, ln in enumerate(lines) if marker in ln]
    assert len(idx) == 1 and old in lines[idx[0]], marker
    lines[idx[0]] = lines[idx[0]].replace(old, new)
    ns = {"__name__": "conditional_cadence_planner_mutant", "__package__": "scripts.scraper"}
    exec(compile("\n".join(lines), "mutant", "exec"), ns)
    with pytest.raises(AssertionError):
        check_expected(run_plan(plan=ns["plan"]))


def test_deterministic_and_two_files_only(tmp_path):
    paths = {k: F / v for k, v in NAMES.items()}
    for o in ("o1", "o2"):
        ccp.run(paths, NOW, tmp_path / o)
    for f in ("conditional_cadence_plan.json", "conditional_cadence_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["conditional_cadence_plan.json", "conditional_cadence_summary.md"]


def test_owner_gated_note(bundle):
    assert bundle["ownerGated"] == ["turning conditional GET on", "real schedule changes", "workflow edits", "live verification"]
    assert "NOT claimed" in ccp.__doc__ and "turning conditional GET on" in ccp.__doc__


def test_cli(tmp_path, capsys):
    args = [x for k, v in NAMES.items() for x in (f"--{k}", str(F / v))]
    assert ccp.main(args + ["--now", NOW, "--out-dir", str(tmp_path)]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
