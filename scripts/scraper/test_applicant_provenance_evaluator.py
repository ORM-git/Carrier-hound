"""Offline tests for applicant_provenance_evaluator (row 86 offline half). Payloads are existing hand-made repo test
fixtures plus one SYNTHETIC test export; expected values are hand-derived in expected.json. No network, no DB."""

from __future__ import annotations

import ast
import copy
import json
import re
from pathlib import Path

import pytest

from scripts.scraper import applicant_provenance_evaluator as ape

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "applicant_provenance"
EXPECTED = json.loads((F / "expected.json").read_text(encoding="utf-8"))


def read(name):
    return json.loads((F / name).read_text(encoding="utf-8"))


def classes(b):
    return {p: {f: v["class"] for f, v in r["fields"].items()} for p, r in b["providers"].items()}


def check_sampling_expected(b):
    assert classes(b) == EXPECTED["sampling"]


@pytest.fixture()
def base():
    return ape.evaluate(read("sampling.json"))


@pytest.fixture()
def synthetic():
    return ape.evaluate(read("sampling_with_synthetic.json"), read("claims.json"))


def test_1_classification_matches_expected_with_paths(base, synthetic):
    check_sampling_expected(base)
    sr = synthetic["providers"]["smartrecruiters"]["fields"]
    want = EXPECTED["sampling_with_synthetic"]
    assert {f: v["class"] for f, v in sr.items()} == want["smartrecruiters"]
    syn = "scripts/scraper/fixtures/applicant_provenance/synthetic_test_export.json"
    for field, paths in want["paths"].items():
        ev = next(e for e in sr[field]["evidence"] if e["export"] == syn)
        assert ev["payloadPaths"] == paths and ev["origin"] == "synthetic_test_export" and ev["itemsScanned"] == 2
    ev = next(e for e in sr["deletionReason"]["evidence"] if e["export"] == syn)
    assert ev["payloadPaths"] == [] and ev["keysPresentNullOnly"] == want["nullOnly"]["deletionReason"]
    gh = base["providers"]["greenhouse"]["fields"]["applicantCount"]["evidence"]
    assert [(e["export"], e["itemsScanned"], e["itemsWithValue"]) for e in gh] == [
        ("scripts/fixtures/greenhouse-response.json", 2, 0), ("scripts/fixtures/python-greenhouse-canary.json", 22, 0)]
    assert base["providers"]["smartrecruiters"]["fields"]["applicantCount"]["evidence"][0]["itemsScanned"] == 3  # pages[*].body.content
    assert base["providers"]["greenhouse"]["sourceKeys"] == ["greenhouse:stripe"]


def test_2_unknown_stays_unknown_absent_never_zero_single_response_never_complete(base, synthetic):
    for b in (base, synthetic):
        for p in ("workable", "recruitee"):
            assert set(classes(b)[p].values()) == {"unknown_unsampled"}
            assert all(v["evidence"] == [] for v in b["providers"][p]["fields"].values())
        assert {r["provider"]: r["completeness"]["class"] for r in b["providers"].values()} == EXPECTED["completeness"]
        for p in ("ashby", "lever"):
            c = b["providers"][p]["completeness"]
            assert c["class"] == "single_response_source" and "unverifiable" in c["caveat"] and "complete" not in c["class"]
    text = json.dumps(base)
    assert '"value": 0' not in text and "applicantCount\": 0" not in text  # absent is never written as a zero
    assert base["summary"]["unknown"] == [f"{p}.{f}" for p in ("recruitee", "workable") for f in ape.FIELDS]
    assert base["summary"]["fieldsNeverSuppliedInSampledExports"] == sorted(ape.FIELDS)
    assert synthetic["summary"]["fieldsNeverSuppliedInSampledExports"] == ["deletionReason"]
    d = read("sampling.json")
    del d["providers"]["lever"]  # not listed at all -> unknown, never absent
    assert set(classes(ape.evaluate(d))["lever"].values()) == {"unknown_unsampled"}


def test_2b_only_supplied_exports_establish_provider_facts(base, synthetic):
    assert base["summary"]["providerFactsEstablished"] is False and synthetic["summary"]["providerFactsEstablished"] is False
    assert synthetic["providers"]["smartrecruiters"]["establishesProviderFact"] is False  # synthetic native is illustration
    d = read("sampling.json")
    d["providers"]["greenhouse"]["exports"] = [dict(d["providers"]["greenhouse"]["exports"][0], origin="supplied_export")]
    assert ape.evaluate(d)["providers"]["greenhouse"]["establishesProviderFact"] is True


def test_3_manufacture_guard_names_rejected_rows(synthetic):
    g = synthetic["manufactureGuard"]
    assert g["checked"] == 7 and g["accepted"] == EXPECTED["guard"]["accepted"]
    assert {r["rowId"]: r["reason"] for r in g["rejected"]} == EXPECTED["guard"]["rejected"]
    assert all(r["verdict"] == "manufactured" for r in g["rejected"])
    c = read("claims.json")
    c["rows"] = [{"rowId": "bare-number", "provider": "smartrecruiters", "field": "applicantCount", "value": 5}]
    assert ape.evaluate(read("sampling_with_synthetic.json"), c)["manufactureGuard"]["rejected"][0]["rowId"] == "bare-number"
    c["rows"] = [{"rowId": "bad-path", "provider": "smartrecruiters", "field": "applicantCount", "value": 12,
                  "provenance": {"export": "scripts/scraper/fixtures/applicant_provenance/synthetic_test_export.json",
                                 "payloadPath": "content[0]..applicantCount"}}]
    assert "not found" in ape.evaluate(read("sampling_with_synthetic.json"), c)["manufactureGuard"]["rejected"][0]["reason"]


@pytest.mark.parametrize("name,mutate", [
    ("sampling", lambda d: d.pop("contractVersion")),
    ("sampling", lambda d: d.update(contractVersion="applicant-provenance-sampling-v0")),
    ("sampling", lambda d: d["providers"]["greenhouse"].update(status="maybe")),
    ("sampling", lambda d: d["providers"]["workable"].update(exports=[{"path": "scripts/fixtures/lever-response.json", "origin": "repo_test_fixture", "items": "$"}])),
    ("sampling", lambda d: d["providers"]["greenhouse"]["exports"][0].update(origin="real")),
    ("sampling", lambda d: d["providers"]["greenhouse"]["exports"][0].update(path="../outside.json")),
    ("sampling", lambda d: d["providers"]["greenhouse"]["exports"][0].update(path="scripts/fixtures/missing.json")),
    ("claims", lambda d: d.pop("contractVersion")),
    ("claims", lambda d: d.update(rows="not-a-list")),
])
def test_4_malformed_input_rejected(name, mutate):
    s, c = read("sampling_with_synthetic.json"), read("claims.json")
    mutate(s if name == "sampling" else c)
    with pytest.raises(ValueError):
        ape.evaluate(s, c)


def _strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _strings(v)


def test_5_negative_controls_and_import_graph(base, synthetic):
    for b in (base, synthetic):
        for flag in ("liveSample", "productionCounts", "dbWrite", "modelChange", "applied", "productionEvidence"):
            assert b[flag] is False
        assert b["evidenceBasis"] == "fixture-derived; not production evidence" and b["status"] == "DRY_RUN_ONLY"
        banned = re.compile(r"\b(live|production|verified-on-prod|applied)\b", re.I)
        texts = [s for s in _strings(b) if s != ape.EVIDENCE_BASIS] + [ape.summarize(b).replace(ape.EVIDENCE_BASIS, "")]
        for s in texts:
            assert not banned.search(s), s
    src = (HERE / "applicant_provenance_evaluator.py").read_text(encoding="utf-8")
    assert "hiddenJob" not in src and "jobright" not in src.lower()  # no competitor field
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
        if py.name.startswith("test_") or py.name == "applicant_provenance_evaluator.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("applicant_provenance_evaluator" in n for n in names), py.name


def test_6_mutation_unknown_as_absent_fails():
    src = (HERE / "applicant_provenance_evaluator.py").read_text(encoding="utf-8")
    marker = '"class": "unknown_unsampled", "evidence": []} for f in FIELDS}  # never absent'
    assert src.count(marker) == 1
    mutant_src = src.replace(marker, '"class": "absent_in_payload", "evidence": []} for f in FIELDS}  # mutated')
    ns = {"__name__": "applicant_provenance_mutant", "__package__": "scripts.scraper", "__file__": str(HERE / "applicant_provenance_evaluator.py")}
    exec(compile(mutant_src, "mutant", "exec"), ns)
    with pytest.raises(AssertionError):
        check_sampling_expected(ns["evaluate"](read("sampling.json")))


def test_deterministic_and_two_files_only(tmp_path):
    for o in ("o1", "o2"):
        ape.run(F / "sampling_with_synthetic.json", F / "claims.json", tmp_path / o)
    for f in ("applicant_provenance.json", "applicant_provenance_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["applicant_provenance.json", "applicant_provenance_summary.md"]


def test_owner_gated_note(base):
    assert base["ownerGated"] == ["sampling real providers", "jobs-model or DB change", "source completeness beyond established facts"]
    assert "NOT claimed" in ape.__doc__


def test_cli(tmp_path, capsys):
    assert ape.main(["--sampling", str(F / "sampling.json"), "--out-dir", str(tmp_path)]) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
