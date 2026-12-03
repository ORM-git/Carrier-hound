"""Row 27: tests for scripts/analysis/extract_skills.py (lives here so the existing CI pytest job runs it)."""
import copy
import json
import re

from scripts.analysis import extract_description as ed
from scripts.analysis import extract_skills as es

CASES = {c["id"]: c for c in json.loads((ed.FIXTURES / "extract_skills_cases.json").read_text(encoding="utf-8"))}


def run(case_id):
    result = es.extract(CASES[case_id])
    assert es.verify(result, CASES[case_id]) == []
    return result


def ids(result, bucket):
    return None if result[bucket] is None else [i["skill"] for i in result[bucket]]


def test_structured_fields_keep_their_stated_level_and_ignore_prose():
    r = run("case:structured-field")
    assert ids(r, "required") == ["python", "postgresql"]
    assert ids(r, "preferred") == ["docker"]
    assert r["unspecified"] is None and r["reasons"]["unspecified"]
    assert "kubernetes" not in json.dumps(r)  # only in prose


def test_section_lists_only():
    r = run("case:section")
    assert ids(r, "required") == ["java", "sql"]
    assert ids(r, "preferred") == ["graphql"]
    assert r["unrecognized"] == [{"source": "requirements", "text": "Clear communication"}]
    text = json.dumps(r)
    assert "aws" not in text and "redis" not in text  # responsibilities bullet and trailing prose are never read


def test_alias_normalization_and_unseparated_level():
    r = run("case:alias-normalization")
    assert ids(r, "unspecified") == ["kubernetes", "golang", "postgresql", "react", "node.js", "typescript"]
    assert [i["display"] for i in r["unspecified"]][:2] == ["Kubernetes", "Go"]
    # A plain "Skills" heading does not separate required vs preferred.
    assert r["required"] is None and r["preferred"] is None
    assert r["reasons"]["required"] and r["reasons"]["preferred"]


def test_absent_is_null_with_reason():
    r = run("case:absent")
    assert r["status"] == "not_stated"
    assert all(r[b] is None for b in es.BUCKETS)
    assert r["reasons"] == {"all": "no explicit skills field or skills/requirements section"}


def test_cues_and_double_statements_go_to_ambiguous():
    r = run("case:cue-conflict")
    reasons = sorted(a["reason"] for a in r["ambiguous"])
    assert reasons == ["preferred cue inside a required list", "stated as both required and preferred"]
    assert ids(r, "required") == [] and ids(r, "preferred") == []


def test_short_aliases_are_case_guarded():
    assert es.find_skills("you'll go far, rest assured") == []
    assert es.find_skills("Go, REST, JS") == [("golang", "Go"), ("rest api", "REST"), ("javascript", "JS")]
    assert es.find_skills("JavaScript not Java") == [("javascript", "JavaScript"), ("java", "Java")]


def test_alias_table_mirrors_ts_canonical_ids():
    ts = (ed.REPO / "src" / "lib" / "matcher" / "scoring.ts").read_text(encoding="utf-8")
    block = ts.split("GENUINE_SKILL_ALIASES", 1)[1].split("};", 1)[0]
    ts_ids = set(re.findall(r'^\s*"?([^":\n]+?)"?:\s*\[', block, re.M))
    assert ts_ids and ts_ids <= set(es.ALIASES)


def test_repo_ats_fixtures_have_no_explicit_skill_source():
    for rec in es.records():
        r = es.extract(rec)
        assert es.verify(r, rec) == []
        if not rec["id"].startswith("case:"):
            assert r["status"] == "not_stated" and r["reasons"] == {"all": "no explicit skills field or skills/requirements section"}


# Mutation tests: fabricated skills or levels must fail verify().
def test_mutation_skill_from_prose_fails():
    bad = copy.deepcopy(run("case:section"))
    bad["required"].append({"skill": "redis", "display": "Redis", "raw": "Redis", "source": "requirements", "evidence": "We also use Redis everywhere."})
    assert es.verify(bad, CASES["case:section"])


def test_mutation_default_skills_when_absent_fails():
    bad = copy.deepcopy(run("case:absent"))
    bad["required"] = [{"skill": "python", "display": "Python", "raw": "Python", "source": "requirements", "evidence": "Python"}]
    assert es.verify(bad, CASES["case:absent"])


def test_mutation_promoting_unseparated_skills_to_required_fails():
    bad = copy.deepcopy(run("case:alias-normalization"))
    bad["required"], bad["unspecified"] = bad["unspecified"], []
    assert any("states unspecified" in e for e in es.verify(bad, CASES["case:alias-normalization"]))


def test_mutation_null_without_reason_fails():
    bad = copy.deepcopy(run("case:structured-field"))
    bad["reasons"].pop("unspecified")
    assert es.verify(bad, CASES["case:structured-field"])
