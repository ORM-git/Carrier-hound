"""Tests for scripts/analysis/dq_seniority.py (Pack 5 A-3, row 16), run by the existing CI pytest step.
Years come from main's src/lib/jobs/requiredYears.ts through tsx (CI runs npm ci before pytest)."""
import copy
import json
import re

import pytest

from scripts.analysis import dq_seniority as d

pytestmark = pytest.mark.skipif(d.tsx_bin() is None, reason="tsx not installed (npm ci) and DQ_TSX not set")

CASES = d.load_cases()


@pytest.fixture(scope="module")
def outs():
    return dict(zip([c["id"] for c in CASES], d.run([c["record"] for c in CASES])))


def _view(o):
    lv, y = o["level"], o["years"]
    return {"level": lv["value"], "candidates": lv.get("candidates"), "levelReason": lv["reason"], "unmapped": lv.get("unmappedTokens"),
            "minYears": y["min"], "maxYears": y["max"], "yearsReason": y["reason"], "flags": sorted(f["code"] for f in o["flags"])}


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_case_matches_pinned_behavior(case, outs):
    assert _view(outs[case["id"]]) == case["expect"]
    assert d.honesty_violations(case["record"], outs[case["id"]]) == []


def test_required_categories_present():
    assert {"explicit", "absent", "conflict"} <= {c["category"] for c in CASES}


def test_absent_is_null_with_reason(outs):
    o = outs["absent-both"]
    assert o["level"]["value"] is None and o["level"]["reason"] == "not stated in source"
    assert o["years"]["min"] is o["years"]["max"] is None and o["years"]["reason"] == "not stated in source"


def test_conflict_keeps_both_evidences(outs):
    f = outs["conflict-junior-10-years"]["flags"][0]
    assert f["evidence"]["title"] == "Junior Developer" and f["evidence"]["min_years"] == 10
    assert "10+ years" in f["evidence"]["quote"]


def test_never_inferred_from_salary_or_company():
    base = {"title": "Engineer", "description": "Great benefits."}
    a, b = d.run([base, {**base, "salary_min": 400000, "salary_max": 900000, "company": "SynthCo-999", "company_size": 50000}])
    assert {k: v for k, v in a.items() if k != "id"} == {k: v for k, v in b.items() if k != "id"}


# ---- mutation tests: fabricated values must fail the honesty check
def test_mutant_defaulting_level_is_caught(outs):
    rec = next(c for c in CASES if c["id"] == "absent-both")["record"]
    o = copy.deepcopy(outs["absent-both"])
    o["level"] = {"value": "mid", "evidence": [], "reason": None}
    assert d.honesty_violations(rec, o)


def test_mutant_defaulting_years_is_caught(outs):
    rec = next(c for c in CASES if c["id"] == "absent-both")["record"]
    o = copy.deepcopy(outs["absent-both"])
    o["years"] = {"min": 0, "max": None, "evidence": [], "reason": None}
    assert d.honesty_violations(rec, o)


def test_mutant_changing_years_value_is_caught(outs):
    rec = next(c for c in CASES if c["id"] == "senior-title-with-years")["record"]
    o = copy.deepcopy(outs["senior-title-with-years"])
    o["years"]["min"] = 7
    assert d.honesty_violations(rec, o)


def test_mutant_null_without_reason_is_caught(outs):
    rec = next(c for c in CASES if c["id"] == "absent-both")["record"]
    o = copy.deepcopy(outs["absent-both"])
    o["level"]["reason"] = None
    assert d.honesty_violations(rec, o)


# ---- provenance: row 24 tokens and main's level vocabulary are reused, not redefined
def test_pinned_tokens_equal_row24_file_when_merged():
    if not d.TOKENS_ROW24.exists():
        pytest.skip("#1073 not merged yet: using the pinned copy")
    real = json.loads(d.TOKENS_ROW24.read_text(encoding="utf-8"))
    pinned = json.loads(d.TOKENS_PINNED.read_text(encoding="utf-8"))
    assert (pinned["seniorityLeading"], pinned["seniorityTrailing"]) == (real["seniorityLeading"], real["seniorityTrailing"])


def test_token_levels_agree_with_main_level_aliases():
    src = (d.ROOT / "src/lib/jobs/experienceLevels.ts").read_text(encoding="utf-8")
    block = src[src.index("const LEVEL_ALIASES"):]
    aliases = dict(re.findall(r'^\s*"?([\w /-]+?)"?:\s*"(\w+)",', block[: block.index("};")], re.M))
    shared = {t: lv for t, lv in d.TOKEN_LEVEL.items() if t in aliases}
    assert shared and all(aliases[t] == lv for t, lv in shared.items()), (shared, aliases)
    assert d.LEVELS == re.findall(r'"(\w+)"', src[src.index("CANONICAL_EXPERIENCE_LEVELS"):src.index("] as const")])


def test_mapped_tokens_are_row24_tokens():
    assert set(d.TOKEN_LEVEL) <= set(d.tokens_source()["seniorityLeading"])


def test_repo_corpus_counts():
    assert d.summarize(d.run(d.corpus_records())) == {"records": 27, "level": {"entry": 3, "lead": 3, "null": 16, "senior": 5}, "years_stated": 0, "flags": {}}
