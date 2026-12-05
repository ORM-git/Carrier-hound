"""Tests for scripts/analysis/extract_education.py (86-list row 28). Lives here so the existing CI pytest step
(`python -m pytest -q scripts/scraper/`) runs it; the evaluator itself is offline and unwired."""
import copy
import json
import pathlib

import pytest

from scripts.analysis.extract_education import NOT_STATED, adapter_fixture_descriptions, coverage, evaluate, verify

ROOT = pathlib.Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "scripts/fixtures/extract_education_cases.json").read_text(encoding="utf-8"))["cases"]
BY_ID = {c["id"]: c for c in CASES}
strip = lambda items: None if items is None else [{k: v for k, v in i.items() if k != "evidence"} for i in items]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_fixture_case(case):
    r, e = evaluate(case["description"]), case["expect"]
    assert verify(r, case["description"]) == []
    for field in ("education", "languages"):
        assert strip(r[field]["value"]) == e[field], field
        if e[field] is None:
            assert r[field]["reason"] == NOT_STATED
    if "ambiguousReasons" in e:
        assert [a["reason"] for a in r["ambiguous"]] == e["ambiguousReasons"]


def test_values_carry_verbatim_evidence_quotes():
    r = evaluate(BY_ID["explicit-degree"]["description"])
    assert r["education"]["value"][0]["evidence"] == "Bachelor's degree in Computer Science or equivalent"
    assert r["education"]["evidence"] == ["Bachelor's degree in Computer Science or equivalent", "MSc or PhD in Statistics"]


def test_subject_modifiers_and_prose_are_not_requirements():
    assert "German tax law" not in json.dumps(evaluate(BY_ID["explicit-language"]["description"]))
    r = evaluate(BY_ID["absent"]["description"])  # "English-speaking clients" in prose, London location
    assert r["languages"] == {"value": None, "reason": NOT_STATED} and r["education"] == {"value": None, "reason": NOT_STATED}


@pytest.mark.parametrize("case_id,mutate", [
    ("absent", lambda r: r.update(education={"value": [{"levels": ["bachelor"], "field": None, "orEquivalent": False, "bucket": "required", "evidence": "Excel"}], "evidence": ["Excel"]})),  # default degree
    ("absent", lambda r: r.update(languages={"value": [{"language": "English", "proficiency": None, "bucket": "required", "evidence": "We are a London team"}], "evidence": []})),  # default language from location
    ("explicit-language", lambda r: r["languages"]["value"][1].update(proficiency="fluent")),  # fabricated proficiency
    ("explicit-degree", lambda r: r["education"]["value"][0].update(levels=["master"])),  # upgraded level
    ("explicit-degree", lambda r: r.update(languages={"value": None})),  # null without a reason
    ("absent", lambda r: r.update(education={"value": [], "evidence": []})),  # [] as a stand-in for "none"
])
def test_mutations_with_fabricated_defaults_fail(case_id, mutate):
    desc = BY_ID[case_id]["description"]
    r = copy.deepcopy(evaluate(desc))
    assert verify(r, desc) == []
    mutate(r)
    assert verify(r, desc) != []


def test_adapter_fixture_corpus():
    docs = adapter_fixture_descriptions()
    results = [evaluate(d) for _, d in docs]
    assert all(verify(r, d) == [] for r, (_, d) in zip(results, docs))
    assert coverage(results)["descriptions"] == 28
