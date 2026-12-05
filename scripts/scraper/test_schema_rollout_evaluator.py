"""Offline tests for schema_rollout_evaluator (row 83 offline half). A small fixture migration set and two preflight
fixtures (one repo_test_fixture, one SYNTHETIC supplied_preflight_output) plus hand-derived expected.json; the repo's
real migration files are also read as text. No DB connection, no credentials, no SQL run."""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import pytest

from scripts.scraper import schema_rollout_evaluator as sre

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "schema_rollout"
MIG = F / "migrations"
EXPECTED = json.loads((F / "expected.json").read_text(encoding="utf-8"))


def read(name):
    return json.loads((F / name).read_text(encoding="utf-8"))


def reg():
    return sre.build_registry([MIG])


def supplied_states(b):
    return b["objectStates"]


def check_supplied(b):
    assert supplied_states(b) == EXPECTED["suppliedStates"]


def test_1_registry_reproduces_documented_objects_with_provenance():
    r = reg()
    assert {k: [x["file"] for x in o["declaredIn"]] for k, o in r["objects"].items()} == EXPECTED["objects"]
    for o in r["objects"].values():
        for x in o["declaredIn"]:
            assert x["datePrefix"] == EXPECTED["datePrefixes"][x["file"].rsplit("/", 1)[1]]
    assert [k for k, o in r["objects"].items() if o["finalState"] == "dropped"] == EXPECTED["dropped"]
    names = " ".join(r["objects"])
    for fake in EXPECTED["notRegistered"]:  # inside a function body, a comment or a string literal
        assert fake not in names
    assert r["objects"]["column:public.widgets.owner_id"]["types"] == {str(MIG.relative_to(sre.REPO_ROOT).as_posix()) + "/20260101a_base.sql": "uuid"}


def test_2_consistency_findings_name_their_files():
    r = reg()
    assert [[f["kind"], f["object"], f["files"]] for f in sorted(r["findings"], key=lambda f: (f["kind"], f["object"]))] == EXPECTED["findings"]
    assert r["annotatedNotAppliedFiles"] == EXPECTED["annotatedNotApplied"]  # c's header mentions b's status but is not marked
    assert len(r["otherFiles"]) == 2


def test_3a_repo_test_fixture_gives_all_unknown_and_the_honesty_line(capsys, tmp_path):
    for pre in (None, read("preflight_repo_test.json")):
        b = sre.evaluate(reg(), pre)
        assert set(b["objectStates"].values()) == {"unknown"} and b["dbStateEstablished"] is False
        assert b["dbStateLine"] == "Live DB state established: false"
        assert "Live DB state established: false" in sre.summarize(b)
        assert b["migrationsWithEvidence"] == [] and all(r["evidence"] == [] for r in b["rollout"])
    assert sre.main(["--migrations-dir", str(MIG), "--preflight", str(F / "preflight_repo_test.json"), "--out-dir", str(tmp_path)]) == 0
    assert "Live DB state established: false" in capsys.readouterr().out


def test_3b_supplied_preflight_split():
    b = sre.evaluate(reg(), read("preflight_supplied_synthetic.json"))
    check_supplied(b)
    assert b["dbStateEstablished"] is True and "Live DB state established: false" not in sre.summarize(b)
    got = {r["file"].rsplit("/", 1)[1]: r["evidence"] for r in b["rollout"]}
    assert got == EXPECTED["suppliedRollout"]
    assert b["stateCounts"]["declared_not_observed"] == 3 and b["stateCounts"]["observed_not_declared"] == 2


@pytest.mark.parametrize("mutate", [
    lambda d: d.pop("contractVersion"),
    lambda d: d.update(contractVersion="schema-rollout-preflight-v0"),
    lambda d: d.update(origin="prod_snapshot"),
    lambda d: d.pop("origin"),
    lambda d: d.update(observed=["public.widgets"]),
    lambda d: d["observed"].update(sequence=["x"]),
    lambda d: d.update(migrationsRecorded="20260101a"),
])
def test_4_malformed_preflight_rejected(mutate):
    d = read("preflight_supplied_synthetic.json")
    mutate(d)
    with pytest.raises(ValueError):
        sre.evaluate(reg(), d)


def _strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _strings(v)


def test_5_negative_controls_banned_words_and_import_graph():
    banned = re.compile(r"\b(live|production|applied|verified-on-prod)\b", re.I)
    allowed = {sre.HONESTY_FALSE, sre.EVIDENCE_BASIS}  # the fixed honesty line and the mandated evidenceBasis label
    real = sre.evaluate(sre.build_registry([Path(d) for d in sre.DEFAULT_DIRS]), None)  # the repo's own migration files
    for b in (sre.evaluate(reg(), None), sre.evaluate(reg(), read("preflight_supplied_synthetic.json")), real):
        for flag in ("dbConnection", "livePreflight", "migrationApplied", "productionEvidence", "credentialsUsed", "applied"):
            assert b[flag] is False
        assert b["evidenceBasis"] == "fixture-derived; not production evidence" and b["status"] == "DRY_RUN_ONLY"
        texts = [s for s in _strings(b) if s not in allowed]
        texts.append(sre.summarize(b).replace(sre.HONESTY_FALSE, ""))
        for s in texts:
            assert not banned.search(s), s
    assert real["registry"]["objects"] and set(real["objectStates"].values()) == {"unknown"}
    src = (HERE / "schema_rollout_evaluator.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "pathlib", "typing", "scripts", "re"}
    for word in ("smtplib", "webhook", "requests", "httpx", "urllib", "supabase.", "psycopg", "connect(", "password"):
        assert word not in src, word
    flags = [n.args[0].value for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add_argument"
             and n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str)]
    assert flags and not any("apply" in f or "disable" in f for f in flags)
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "schema_rollout_evaluator.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("schema_rollout_evaluator" in n for n in names), py.name


def test_migration_files_untouched_by_a_run(tmp_path):
    before = {p: p.read_bytes() for d in sre.DEFAULT_DIRS for p in (sre.REPO_ROOT / d).glob("*.sql")}
    sre.run([Path(d) for d in sre.DEFAULT_DIRS], None, tmp_path)
    assert {p: p.read_bytes() for p in before} == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["schema_rollout_evaluation.json", "schema_rollout_summary.md"]


def test_6_mutation_not_observed_as_observed_fails():
    src = (HERE / "schema_rollout_evaluator.py").read_text(encoding="utf-8")
    old = '"declared_and_observed" if key in observed else "declared_not_observed"  # state: not observed'
    assert src.count(old) == 1
    ns = {"__name__": "schema_rollout_mutant", "__file__": str(HERE / "schema_rollout_evaluator.py")}
    exec(compile(src.replace(old, '"declared_and_observed"  # mutated'), "mutant", "exec"), ns)
    with pytest.raises(AssertionError):
        check_supplied(ns["evaluate"](reg(), read("preflight_supplied_synthetic.json")))


def test_deterministic(tmp_path):
    for o in ("o1", "o2"):
        sre.run([MIG], F / "preflight_supplied_synthetic.json", tmp_path / o)
    for f in ("schema_rollout_evaluation.json", "schema_rollout_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()


def test_owner_gated_note():
    b = sre.evaluate(reg(), None)
    assert b["ownerGated"] == ["running the real preflight", "choosing and running any migration", "DB state"]
    assert "NOT claimed" in sre.__doc__ and "No database connection" in sre.__doc__
