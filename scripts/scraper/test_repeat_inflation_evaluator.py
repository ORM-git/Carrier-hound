"""Offline tests for repeat_inflation_evaluator (row 39 offline half). SYNTHETIC #973-shaped bundle, job rows and
observations; hand-derived expected.json. No network, no DB, no route change."""

from __future__ import annotations

import ast
import json
import re
import tempfile
from pathlib import Path

import pytest

from scripts.scraper import fetch_stats_aggregator as fsa
from scripts.scraper import offline_fetch_evidence as ofe
from scripts.scraper import repeat_inflation_evaluator as rie

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "repeat_inflation"
EXPECTED = json.loads((F / "expected.json").read_text(encoding="utf-8"))
NOW, TZ = "2026-12-01T12:00:00Z", "+05:30"
DAYS = ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]


def docs():
    return {k: json.loads((F / f"{v}.json").read_text(encoding="utf-8"))
            for k, v in (("stats", "stats_bundle"), ("jobs", "job_rows"), ("observations", "observations"))}


def ev(now=NOW, tz=TZ, d=None, evaluate=rie.evaluate):
    d = d or docs()
    return evaluate(d["stats"], d["jobs"], d["observations"], now, tz, DAYS)


def rules_table(b):
    return {r["day"]: [r["active_created_utc_day"]["count"], r["retained_canonical_tz_day"]["count"], r["discrepancy"]]
            for r in b["countingRules"]}


def check_core(b):
    assert {r["rowRef"]: r["category"] for r in b["rows"]} == EXPECTED["categories"]
    assert b["categoryCounts"] == EXPECTED["categoryCounts"]
    assert {k: v for k, v in b["inflation"].items()} == {k: v for k, v in EXPECTED["inflation"].items() if k != "why"}


@pytest.fixture()
def bundle():
    return ev()


def test_1_one_category_per_row_with_evidence(bundle):
    check_core(bundle)
    assert len(bundle["rows"]) == len({r["rowRef"] for r in bundle["rows"]}) == 17
    assert all(r["category"] in rie.CATEGORIES and r["reason"] and r["evidence"] for r in bundle["rows"])
    jobs = {j["id"]: j for j in docs()["jobs"]["rows"]}
    for r in bundle["rows"]:
        if r["rowRef"].startswith("jobs["):
            jid = r["rowRef"][6:-2]
            assert r["evidence"]["source_job_id"] == jobs[jid]["source_job_id"] and r["evidence"]["created_at"] == jobs[jid]["created_at"]


def test_2_repeat_inflation_matches_hand_computed(bundle):
    i = bundle["inflation"]
    assert i["overallInflationFactor"] == 2.0 and i["perSourcePair"] == EXPECTED["inflation"]["perSourcePair"]


def test_3_counting_rules_and_shifts_change_only_documented_outputs(bundle):
    assert rules_table(bundle) == EXPECTED["rules"]["base"]
    shifted_tz = ev(tz="+00:00")
    assert rules_table(shifted_tz) == {k: v for k, v in EXPECTED["rules"]["tz_+00:00"].items() if k != "why"}
    shifted_now = ev(now="2026-12-01T05:00:00Z")
    assert rules_table(shifted_now) == {k: v for k, v in EXPECTED["rules"]["now_2026-12-01T05:00:00Z"].items() if k != "why"}
    for other in (shifted_tz, shifted_now):  # classification and inflation do not depend on the clock or zone
        check_core(other)
    assert all(r["note"].endswith("neither is the truth") for r in bundle["countingRules"])


def test_3b_wall_clock_and_machine_zone_never_read(bundle, monkeypatch):
    class NoWallClock(ofe.datetime):
        @classmethod
        def now(cls, tz=None):
            raise AssertionError("wall clock read")
        utcnow = today = now
    import time
    monkeypatch.setattr(ofe, "datetime", NoWallClock)
    monkeypatch.setattr(time, "time", lambda: (_ for _ in ()).throw(AssertionError("wall clock read")))
    monkeypatch.setenv("TZ", "America/Los_Angeles")
    assert ev() == bundle
    src = (HERE / "repeat_inflation_evaluator.py").read_text(encoding="utf-8")
    assert not re.search(r"\.now\(|utcnow|time\.time|date\.today|localtime|astimezone\(\)", src)


def test_4_insufficient_evidence_is_marked_never_zero(bundle):
    for r in bundle["countingRules"]:
        for rule in ("active_created_utc_day", "retained_canonical_tz_day"):
            if r[rule]["status"] == "insufficient_evidence":
                assert r[rule]["count"] is None and r["discrepancy"] is None
    assert {k: s["evidenceStatus"] for k, s in bundle["sources"].items()} == EXPECTED["sources"]
    d = docs()
    d["jobs"]["rows"], d["observations"]["rows"] = [], []
    assert all(r[k]["status"] == "insufficient_evidence" for r in ev(d=d)["countingRules"]
               for k in ("active_created_utc_day", "retained_canonical_tz_day"))


@pytest.mark.parametrize("args", [
    {"tz": "IST"}, {"tz": "+5:30"}, {"tz": "+25:00"},
])
def test_bad_offset_rejected(args):
    with pytest.raises(ValueError):
        ev(**args)


@pytest.mark.parametrize("name,mutate", [
    ("stats", lambda d: d.pop("contractVersion")),
    ("stats", lambda d: d.update(status="DRY_RUN_ONLY")),
    ("jobs", lambda d: d.update(contractVersion="jobs-v0")),
    ("observations", lambda d: d.pop("contractVersion")),
    ("jobs", lambda d: d.update(productionEvidence=True)),
    ("jobs", lambda d: d["rows"][0].pop("created_at")),
    ("observations", lambda d: d["rows"].append({"source_id": "greenhouse:acme", "source_job_id": "1", "seen_at": "2026-11-01T00:00:00Z"})),
])
def test_malformed_input_rejected(name, mutate):
    d = docs()
    mutate(d[name])
    with pytest.raises(ValueError):
        ev(d=d)


def test_fixture_bundle_has_973_shape():
    with tempfile.TemporaryDirectory() as tmp:
        fsa.run(HERE / "fixtures" / "fetch_stats" / "runs", NOW, fsa.DEFAULT_CAPABILITIES, Path(tmp))
        real = json.loads((Path(tmp) / "fetch_stats_bundle.json").read_text(encoding="utf-8"))
    keys = set(next(iter(real["sources"].values())))
    assert all(set(s) == keys for s in docs()["stats"]["sources"].values())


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
    for flag in ("liveCounts", "productionCounts", "dbConnection", "statsRouteChange", "applied", "productionEvidence"):
        assert bundle[flag] is False
    assert bundle["evidenceBasis"] == "fixture-derived; not production evidence" and bundle["status"] == "DRY_RUN_ONLY"
    banned = re.compile(r"\b(live|production|applied|verified-on-prod)\b", re.I)
    for s in [s for s in _strings(bundle) if s != rie.EVIDENCE_BASIS] + [rie.summarize(bundle).replace(rie.EVIDENCE_BASIS, "")]:
        assert not banned.search(s), s
    assert not re.search(r"\b(recommend|should adopt|correct rule|true count)\b", json.dumps(bundle), re.I)
    src = (HERE / "repeat_inflation_evaluator.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "pathlib", "typing", "scripts"}
    for word in ("smtplib", "webhook", "requests", "httpx", "urllib", "supabase", "psycopg"):
        assert word not in src
    flags = [n.args[0].value for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add_argument"
             and n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str)]
    assert flags and not any("apply" in f or "disable" in f for f in flags)
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "repeat_inflation_evaluator.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("repeat_inflation_evaluator" in n for n in names), py.name


def test_6_mutation_repost_counted_as_arrival_fails():
    src = (HERE / "repeat_inflation_evaluator.py").read_text(encoding="utf-8")
    old = 'cat, why = "repost", '
    assert src.count(old) == 1 and "# rule: repost" in src
    ns = {"__name__": "repeat_inflation_mutant", "__package__": "scripts.scraper", "__file__": str(HERE / "repeat_inflation_evaluator.py")}
    exec(compile(src.replace(old, 'cat, why = "arrival", '), "mutant", "exec"), ns)
    with pytest.raises(AssertionError):
        check_core(ev(evaluate=ns["evaluate"]))


def test_deterministic_and_two_files_only(tmp_path):
    paths = {"stats": F / "stats_bundle.json", "jobs": F / "job_rows.json", "observations": F / "observations.json"}
    for o in ("o1", "o2"):
        rie.run(paths, NOW, TZ, DAYS, tmp_path / o)
    for f in ("repeat_inflation.json", "repeat_inflation_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["repeat_inflation.json", "repeat_inflation_summary.md"]


def test_owner_gated_note(bundle):
    assert bundle["ownerGated"] == ["which counting rule public stats adopts", "measurement on real data", "any stats route change"]
    assert "NOT claimed" in rie.__doc__


def test_cli(tmp_path, capsys):
    assert rie.main(["--stats", str(F / "stats_bundle.json"), "--jobs", str(F / "job_rows.json"), "--observations", str(F / "observations.json"),
                     "--now", NOW, "--tz-offset", TZ, "--days", ",".join(DAYS), "--out-dir", str(tmp_path)]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
