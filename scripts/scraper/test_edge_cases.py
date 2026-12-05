"""Edge-case corpus checks for the Pack 1-3 evaluators (Pack 4 A-2), wired into the existing CI pytest step.
Each evaluator's ACTUAL behavior on scripts/fixtures/edge_*.json is pinned in edge_results.json (crashes included,
never fixed here). Once an evaluator is in this checkout, any change in that behavior fails, so a fix or a regression
is loud; until then its test skips."""
import json

import pytest

from scripts.analysis import parity_edge as pe

CASES = pe.load_cases()
PINNED = json.loads(pe.RESULTS.read_text(encoding="utf-8"))["results"]


@pytest.mark.parametrize("ev", list(pe.TS) + list(pe.PY))
def test_evaluator_behavior_on_edge_corpus_is_unchanged(ev):
    if not pe.present(ev):
        pytest.skip(f"{(pe.TS.get(ev) or pe.PY[ev])[0]} not in this checkout yet (its PR is unmerged)")
    changed = pe.check(ev)
    assert changed == [], f"{ev} behaves differently on: {changed} (update the pin and the owner-question list together)"


def test_every_case_is_pinned_from_its_evaluators_pr():
    assert sorted(c["id"] for c in CASES) == sorted(PINNED)
    for c in CASES:
        p = PINNED[c["id"]]
        assert p["evaluator"] == c["evaluator"] and p["source"]["pr"] == pe.SOURCES[c["evaluator"]] and p["source"]["head"]
        assert p["result"]["outcome"] in ("ok", "error")


def test_corpus_covers_every_category_and_evaluator():
    assert {c["category"] for c in CASES} == set(pe.CATEGORIES)
    assert {c["evaluator"] for c in CASES} == set(pe.TS) | set(pe.PY)


def test_huge_cases_really_are_100kb():
    sizes = {c["id"]: len(json.dumps(c["input"], ensure_ascii=False)) for c in CASES if c["category"] == "huge_description" and c["id"] != "h24-10kb-title"}
    assert sizes and all(n >= 100_000 for n in sizes.values()), sizes


def test_macros_expand():
    assert pe.expand({"$concat": ["a", {"$repeat": "b", "times": 3}]}) == "abbb"
    assert pe.shrink("x" * 2001)["$len"] == 2001 and pe.shrink(list(range(51)))["$items"] == 51
