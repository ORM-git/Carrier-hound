"""Tests for scripts/analysis/extract_description.py (86-list row 26). Lives here so the existing CI pytest step
(`python -m pytest -q scripts/scraper/`) runs it; the evaluator itself is offline and unwired."""
import copy
import json
import pathlib

import pytest

from scripts.analysis.extract_description import adapter_fixture_descriptions, evaluate, summarize, verify

ROOT = pathlib.Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "scripts/fixtures/extract_description_cases.json").read_text(encoding="utf-8"))["cases"]
BY_ID = {c["id"]: c for c in CASES}


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_fixture_case(case):
    r, e = evaluate(case["description"]), case["expect"]
    assert r["status"] == e["status"]
    assert verify(r) == []
    if "sections" in e:
        assert {k: len(v) for k, v in r["sections"].items()} == e["sections"]
    if "reason" in e:
        assert r["reason"] == e["reason"] and r["sections"] == {}
    if "droppedBlocks" in e:
        assert r["markup"]["droppedBlocks"] == e["droppedBlocks"]
        assert r["markup"]["residue"] == e["residue"]
    if "boilerplateKinds" in e:
        assert sorted({b["kind"] for b in r["boilerplate"]}) == sorted(e["boilerplateKinds"])


def test_html_residue_is_decoded_and_scripts_never_reach_items():
    r = evaluate(BY_ID["html-residue"]["description"])
    assert r["markup"]["entityPasses"] == 2
    assert r["sections"]["responsibilities"] == ["Ship & maintain APIs", "Own on-call"]
    assert "track()" not in r["text"] and "color:red" not in r["text"]


def test_boilerplate_reports_matched_string_and_never_becomes_an_item():
    r = evaluate(BY_ID["boilerplate-footer"]["description"])
    assert {"kind": "eeo", "matched": "Equal Opportunity Employer", "line": 4} in r["boilerplate"]
    assert r["sections"] == {"requirements": ["SQL", "Python"]}
    flat = [i for items in r["sections"].values() for i in items]
    assert not any("accommodation" in i.lower() for i in flat)


def test_prose_keywords_never_create_sections():
    # "requirements" and "benefits" appear only as words in prose.
    assert evaluate(BY_ID["no-headings"]["description"])["sections"] == {}


@pytest.mark.parametrize("mutate", [
    lambda r: r["sections"].setdefault("benefits", []).append("Unlimited PTO"),  # fabricated section
    lambda r: r["sections"]["requirements"].append("Kubernetes"),  # fabricated item
    lambda r: r.update(headings=[]),  # sections with no heading evidence
])
def test_mutations_with_fabricated_sections_fail_verification(mutate):
    r = copy.deepcopy(evaluate(BY_ID["clean-multi-section"]["description"]))
    assert verify(r) == []
    mutate(r)
    assert verify(r) != []


def test_unsplit_without_reason_fails_verification():
    r = evaluate(BY_ID["no-headings"]["description"])
    r["reason"] = None
    assert verify(r) != []


def test_adapter_fixture_corpus_counts():
    results = [evaluate(d) for _, d in adapter_fixture_descriptions()]
    assert all(verify(r) == [] for r in results)
    s = summarize(results)
    assert s["descriptions"] == 28
    assert s["split"] + s["unsplit"] == 28
