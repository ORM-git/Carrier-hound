"""Row 28: tests for scripts/analysis/extract_education.py (lives here so the existing CI pytest job runs it)."""
import copy
import json

from scripts.analysis import extract_description as ed
from scripts.analysis import extract_education as ee

CASES = {c["id"]: c for c in json.loads((ed.FIXTURES / "extract_education_cases.json").read_text(encoding="utf-8"))}


def run(case_id):
    result = ee.extract(CASES[case_id])
    assert ee.verify(result, CASES[case_id]) == []
    return result


def test_explicit_degree_with_evidence_quote():
    r = run("case:explicit-degree")
    assert r["education"] == [
        {"value": ["bachelor", "master"], "evidence": "Bachelor's or Master's degree in Computer Science", "source": "requirements"},
        {"value": ["doctorate"], "evidence": "PhD in Statistics preferred", "source": "education"},
    ]
    assert r["languages"] is None and r["reasons"]["languages"] == ee.NOT_STATED  # "MS Office" is not a degree


def test_explicit_language_with_proficiency_only_when_attributable():
    r = run("case:explicit-language")
    got = [(v["value"], v["proficiency"], v["source"]) for v in r["languages"]]
    assert got == [("German", "Fluent", "languages"), ("English", "C1", "languages"),
                   ("French", None, "requirements"), ("Spanish", None, "requirements")]
    assert r["ambiguous"] == [{"field": "languages", "reason": "language name used as a modifier: German", "evidence": "Proficiency in German tax law", "source": "requirements"}]
    assert r["education"] is None and r["reasons"]["education"] == ee.NOT_STATED


def test_absent_is_null_with_reason_even_when_prose_mentions_it():
    r = run("case:absent")
    assert r["education"] is None and r["languages"] is None
    assert r["reasons"] == {"education": "not stated in source", "languages": "not stated in source"}
    assert r["ambiguous"] == []


def test_negated_and_level_less_degrees_are_ambiguous_not_values():
    r = run("case:negated-and-vague")
    assert r["education"] is None and r["reasons"]["education"] == ee.NOT_STATED
    assert sorted(a["reason"] for a in r["ambiguous"]) == ["negated", "no degree level stated"]


def test_repo_ats_fixtures_state_nothing():
    for rec in ee.records():
        r = ee.extract(rec)
        assert ee.verify(r, rec) == []
        if not rec["id"].startswith("case:"):
            assert r["education"] is None and r["languages"] is None


# Mutation tests: fabricated defaults must fail verify().
def test_mutation_default_bachelor_when_absent_fails():
    bad = copy.deepcopy(run("case:absent"))
    bad["education"] = [{"value": ["bachelor"], "evidence": "", "source": "requirements"}]
    bad["reasons"].pop("education")
    assert ee.verify(bad, CASES["case:absent"])


def test_mutation_default_english_fails():
    bad = copy.deepcopy(run("case:explicit-degree"))
    bad["languages"] = [{"value": "English", "proficiency": None, "evidence": "Bachelor's or Master's degree in Computer Science", "source": "requirements"}]
    assert any("not stated as a language" in e for e in ee.verify(bad, CASES["case:explicit-degree"]))


def test_mutation_invented_proficiency_fails():
    bad = copy.deepcopy(run("case:explicit-language"))
    bad["languages"][2]["proficiency"] = "native"
    assert any("proficiency" in e for e in ee.verify(bad, CASES["case:explicit-language"]))


def test_mutation_value_from_prose_or_responsibilities_fails():
    bad = copy.deepcopy(run("case:absent"))
    bad["education"] = [{"value": ["master"], "evidence": "Mentor Master's students", "source": "responsibilities"}]
    bad["reasons"].pop("education")
    assert ee.verify(bad, CASES["case:absent"])


def test_mutation_upgraded_level_fails():
    bad = copy.deepcopy(run("case:explicit-degree"))
    bad["education"][0]["value"] = ["master"]
    assert any("not stated" in e for e in ee.verify(bad, CASES["case:explicit-degree"]))


def test_mutation_null_without_reason_fails():
    bad = copy.deepcopy(run("case:absent"))
    bad["reasons"] = {}
    assert len(ee.verify(bad, CASES["case:absent"])) == 2
