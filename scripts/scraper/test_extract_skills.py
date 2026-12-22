"""Tests for scripts/analysis/extract_skills.py (86-list row 27). Lives here so the existing CI pytest step
(`python -m pytest -q scripts/scraper/`) runs it; the evaluator itself is offline and unwired."""
import copy
import json
import pathlib
import re

import pytest

from scripts.analysis.extract_skills import adapter_fixture_jobs, coverage, evaluate, load_table, verify

ROOT = pathlib.Path(__file__).resolve().parents[2]
TABLE = load_table()
CASES = json.loads((ROOT / "scripts/fixtures/extract_skills_cases.json").read_text(encoding="utf-8"))["cases"]
BY_ID = {c["id"]: c for c in CASES}
names = lambda items: None if items is None else [e["skill"] for e in items]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_fixture_case(case):
    r, e = evaluate(case, TABLE), case["expect"]
    assert r["status"] == e["status"]
    assert verify(r, case, TABLE) == []
    for bucket in ("required", "preferred", "unspecified"):
        if bucket in e:
            assert names(r[bucket]) == e[bucket], bucket
    if "reason" in e:
        assert r["reason"] == e["reason"]
        assert r["required"] is None and r["preferred"] is None and r["unspecified"] is None
    if "unrecognizedStructured" in e:
        assert r["unrecognizedStructured"] == e["unrecognizedStructured"]
    if "ambiguousReasons" in e:
        assert [a["reason"] for a in r["ambiguous"]] == e["ambiguousReasons"]


def test_alias_normalization_keeps_raw_text():
    r = evaluate(BY_ID["alias-normalization"], TABLE)
    k8s = r["unspecified"][0]
    assert (k8s["skill"], k8s["raw"], k8s["evidence"]) == ("Kubernetes", "K8s", "K8s, nodejs and Postgres")
    assert "Go" not in names(r["unspecified"])  # "go-getter" is not Go


def test_prose_outside_sections_adds_nothing():
    # "Rust and Kafka" sit in a paragraph after the lists; the absent case names skills only in prose.
    assert "Kafka" not in json.dumps(evaluate(BY_ID["sections-separated"], TABLE))
    assert evaluate(BY_ID["absent"], TABLE)["status"] == "not_stated"


def test_unseparated_source_never_gets_required_or_preferred():
    r = evaluate(BY_ID["alias-normalization"], TABLE)
    assert r["required"] is None and r["preferred"] is None
    assert r["bucketReasons"] == {"required": "not stated in source", "preferred": "not stated in source"}


@pytest.mark.parametrize("mutate", [
    lambda r: r["required"].append({"skill": "Java", "id": "java", "raw": "Java", "evidence": "Experience with Java helps.", "provenance": "prose"}),  # inferred from prose
    lambda r: r.update(unspecified=[]),  # fabricated empty bucket: [] would claim the source states none
    lambda r: r["required"][0].update(id="java"),  # normalized to a skill its alias does not reach
    lambda r: r.update(preferred=None, bucketReasons={}),  # null without a reason
])
def test_mutations_fail_verification(mutate):
    case = BY_ID["structured-fields"]
    r = copy.deepcopy(evaluate(case, TABLE))
    assert verify(r, case, TABLE) == []
    mutate(r)
    assert verify(r, case, TABLE) != []


def test_alias_table_mirrors_scorer_table():
    src = (ROOT / "src/lib/matcher/scoring.ts").read_text(encoding="utf-8")
    block = src[src.index("GENUINE_SKILL_ALIASES: Record<string, string[]> = {"):]
    block = block[: block.index("};")]
    scorer = {m.group(1) or m.group(2): re.findall(r'"([^"]+)"', m.group(3))
              for m in re.finditer(r'^\s*(?:"([^"]+)"|([\w]+)):\s*\[([^\]]*)\]', block, re.M)}
    assert {s["id"]: s["aliases"] for s in TABLE["skills"]} == scorer


def test_adapter_fixture_corpus():
    jobs = adapter_fixture_jobs()
    results = [evaluate(j, TABLE) for j in jobs]
    assert all(verify(r, j, TABLE) == [] for r, j in zip(results, jobs))
    c = coverage(results)
    assert c["jobs"] == 28 and c["extracted"] + c["notStated"] == 28
