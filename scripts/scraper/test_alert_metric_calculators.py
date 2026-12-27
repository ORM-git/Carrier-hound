"""Offline tests for alert_metric_calculators (row 82 offline half). Fixtures: a SYNTHETIC #973-shaped stats bundle, the
#981 evaluator's output over it, SYNTHETIC job rows / inventory / thresholds, and hand-computed expected.json.
No network, no DB, nothing fired, routed or delivered."""

from __future__ import annotations

import ast
import copy
import json
import re
from pathlib import Path

import pytest

from scripts.scraper import alert_metric_calculators as amc
from scripts.scraper import fetch_stats_aggregator as fsa
from scripts.scraper import offline_fetch_evidence as ofe

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "alert_metrics"
NOW = "2026-12-01T06:00:00Z"
NAMES = {"stats": "stats_bundle.json", "health": "source_health_bundle.json", "jobs": "job_rows.json",
         "inventory": "coverage_inventory.json", "thresholds": "thresholds.json"}
EXPECTED = json.loads((F / "expected.json").read_text(encoding="utf-8"))


def docs():
    return {k: json.loads((F / v).read_text(encoding="utf-8")) for k, v in NAMES.items()}


def calc(d=None, now=NOW, module=amc):
    d = d or docs()
    return module.calculate(d["stats"], d["health"], d["jobs"], d["inventory"], d["thresholds"], now)


def check_evaluations(b):
    got = {f"{e['metric']}|{e['subjectLevel']}|{e['subject']}": [e["crossedThreshold"], e["would_notify"]] for e in b["evaluations"]}
    want = {k: v for k, v in EXPECTED["evaluations"].items() if k != "why"}
    assert got == want


@pytest.fixture()
def bundle():
    return calc()


def test_1_rates_quantiles_coverage_match_expected(bundle):
    dr = bundle["duplicateRepost"]
    for key, want in EXPECTED["duplicateRepost"].items():
        got = dr["bySource"][key.split(":", 1)[1]] if key.startswith("source:") else dr["byBoard"][key]
        assert {k: got[k] for k in want if k != "why"} == {k: v for k, v in want.items() if k != "why"}, key
    for src, want in EXPECTED["freshness"].items():
        f = bundle["freshness"][src]
        assert f["measuredBoards"] == want["measuredBoards"]
        assert f["quantilesHours"] == {"p50": want["p50"], "p90": want["p90"], "p99": want["p99"]}, src
        if "gatedOut" in want:
            assert f["gatedOut"] == want["gatedOut"]
    cov = {f"{c['country']}x{c['occupation']}": {k: c[k] for k in ("jobs", "zero", "unverifiable")} for c in bundle["coverage"]}
    assert cov == EXPECTED["coverage"]


def test_2_threshold_crossing_both_sides(bundle):
    check_evaluations(bundle)
    t = docs()["thresholds"]
    for metric, e in t["metrics"].items():
        for level in ("warn", "crit"):
            limit = e[level]
            on, off = (limit, limit - 0.001) if e["direction"] == "above" else (limit - 0.001, limit)
            assert amc.evaluate_threshold(metric, on, t)["would_notify"] is True, (metric, level, on)
            r = amc.evaluate_threshold(metric, off, t)
            assert r["crossedThreshold"] != level, (metric, level, off)
        assert amc.evaluate_threshold(metric, None, t)["would_notify"] is None  # unverifiable is never false or zero
    safe = {"above": -1.0, "below": 10**6}
    for metric, e in t["metrics"].items():
        assert amc.evaluate_threshold(metric, safe[e["direction"]], t) | {} == {
            **amc.evaluate_threshold(metric, safe[e["direction"]], t), "crossedThreshold": None, "would_notify": False}


def test_3_fixture_clock_drives_all_time_math(bundle, monkeypatch):
    class NoWallClock(ofe.datetime):
        @classmethod
        def now(cls, tz=None):
            raise AssertionError("wall clock read")
        utcnow = today = now
    import time
    monkeypatch.setattr(ofe, "datetime", NoWallClock)
    monkeypatch.setattr(time, "time", lambda: (_ for _ in ()).throw(AssertionError("wall clock read")))
    assert calc() == bundle
    later = calc(now="2026-12-02T06:00:00Z")
    assert later["freshness"]["greenhouse"]["quantilesHours"] == {"p50": 29.0, "p90": 54.0, "p99": 104.0}
    # window 11-25T06..12-02T06: j01..j05 plus j08 (no longer after the clock); j06 still outside
    g01 = later["duplicateRepost"]["byBoard"]["greenhouse:g01"]
    assert (g01["rowsInWindow"], g01["invalidRows"], g01["outsideWindow"]) == (6, 0, 1)
    src = (HERE / "alert_metric_calculators.py").read_text(encoding="utf-8")
    assert not re.search(r"\.now\(|utcnow|time\.time|date\.today", src)


@pytest.mark.parametrize("name,mutate", [
    ("stats", lambda d: d.pop("contractVersion")),
    ("health", lambda d: d.update(contractVersion="source-health-dry-run-v1")),
    ("jobs", lambda d: d.pop("contractVersion")),
    ("inventory", lambda d: d.update(contractVersion="unknown-schema")),
    ("thresholds", lambda d: d.update(status="POLICY")),
    ("stats", lambda d: d.update(productionEvidence=True)),
    ("health", lambda d: d.update(liveSourceHealth=True)),
    ("thresholds", lambda d: d["metrics"]["duplicate_rate"].update(warn=0.5)),  # warn above crit
    ("thresholds", lambda d: d["metrics"].pop("repost_rate")),
    ("thresholds", lambda d: d.update(lookbackDays=0)),
    ("inventory", lambda d: d["cells"].append({"country": "X", "occupation": "y", "jobs": -1})),
])
def test_4_malformed_or_live_looking_input_rejected(name, mutate):
    d = docs()
    mutate(d[name])
    with pytest.raises(ValueError):
        calc(d)


def test_fixture_shapes_match_973_and_981_contracts():
    with_973 = {}
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, Path(tmp))
        with_973 = json.loads((Path(tmp) / "fetch_stats_bundle.json").read_text(encoding="utf-8"))
    stats = docs()["stats"]
    real_keys = set(next(iter(with_973["sources"].values())))
    assert all(set(s) == real_keys for s in stats["sources"].values())  # #973 per-source shape, exactly
    assert set(with_973) - {"note"} <= set(stats)
    health = docs()["health"]
    assert health["contractVersion"] == "source-health-dry-run-v2" and health["input"]["kind"] == "stats_bundle"
    assert {k: s["state"] for k, s in health["sources"].items() if not k.startswith("greenhouse:g0") and k != "greenhouse:g10"} == {
        "ashby:a1": "single_response_unverifiable", "greenhouse:g11": "never_complete", "smartrecruiters:s1": "healthy",
        "smartrecruiters:s2": "healthy", "workable:w1": "unknown"}
    assert health["sources"]["greenhouse:g10"]["state"] == "stale"


def test_board_absent_from_health_is_not_zero_lag():
    d = docs()
    del d["health"]["sources"]["smartrecruiters:s2"]
    f = calc(d)["freshness"]["smartrecruiters"]
    assert f["absentFromHealth"] == ["smartrecruiters:s2"] and f["quantilesHours"]["p90"] == 0.5


def _strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _strings(v)


def test_5_negative_controls_and_import_graph(bundle):
    for flag in ("liveBaseline", "alert", "fired", "routed", "sent", "deliveryProof", "approvalEvidence", "productionEvidence"):
        assert bundle[flag] is False
    assert bundle["evidenceBasis"] == "fixture-derived; not production evidence" and bundle["status"] == "DRY_RUN_ONLY"
    banned = re.compile(r"\b(sent|delivered|paged)\b", re.I)
    for s in list(_strings(bundle)) + [amc.summarize(bundle)]:
        assert not banned.search(s), s
    for e in bundle["evaluations"]:
        assert not {"severity", "route", "recipient", "target", "send"} & set(e)
    src = (HERE / "alert_metric_calculators.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "pathlib", "typing", "scripts"}
    for word in ("smtplib", "webhook", "requests", "httpx", "urllib", "supabase", "psycopg"):
        assert word not in src
    flags = [n.args[0].value for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add_argument"
             and n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str)]
    assert flags and not any("apply" in f or "disable" in f for f in flags)
    assert not any("apply" in f or "disable" in f for f in re.findall(r'f"--\{?(\w+)', src))
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "alert_metric_calculators.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("alert_metric_calculators" in n for n in names), py.name


MARK = "# threshold comparison"


@pytest.mark.parametrize("replacement", [
    "if False:",  # the whole comparison deleted
    "if (e[\"direction\"] == \"above\" and value >= limit):",  # the "below" comparison deleted
    "if (e[\"direction\"] == \"below\" and value < limit):",  # the "above" comparison deleted
])
def test_6_mutation_deleting_a_threshold_comparison_fails(replacement):
    src = (HERE / "alert_metric_calculators.py").read_text(encoding="utf-8")
    lines = src.splitlines()
    idx = [i for i, ln in enumerate(lines) if ln.rstrip().endswith(MARK)]
    assert len(idx) == 1, "exactly one marked threshold comparison"
    indent = lines[idx[0]][: len(lines[idx[0]]) - len(lines[idx[0]].lstrip())]
    lines[idx[0]] = indent + replacement
    ns = {"__name__": "alert_metric_calculators_mutant", "__package__": "scripts.scraper"}
    exec(compile("\n".join(lines), "mutant", "exec"), ns)

    class Mutant:
        calculate = staticmethod(ns["calculate"])
    with pytest.raises(AssertionError):
        check_evaluations(calc(module=Mutant))


def test_7_deterministic_and_two_files_only(tmp_path):
    paths = {k: F / v for k, v in NAMES.items()}
    for o in ("o1", "o2"):
        amc.run(paths, NOW, tmp_path / o)
    for f in ("alert_metrics_bundle.json", "alert_metrics_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["alert_metrics_bundle.json", "alert_metrics_summary.md"]


def test_owner_gated_items_named(bundle):
    assert bundle["ownerGated"] == ["live baselines", "delivery wiring", "real alert verification"]
    doc = amc.__doc__
    assert "live baselines, delivery wiring, real alert verification" in doc and "NOT claimed" in doc


def test_cli(tmp_path, capsys):
    args = [x for k, v in NAMES.items() for x in (f"--{k}", str(F / v))]
    assert amc.main(args + ["--now", NOW, "--out-dir", str(tmp_path)]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
