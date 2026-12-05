"""Tests for scripts/analysis/dq_remote.py (Pack 5 A-2, row 19), run by the existing CI pytest step.
The extraction runs main's src/lib/jobs/remoteEligibilityDetails.ts through tsx (CI runs npm ci before pytest)."""
import copy

import pytest

from scripts.analysis import dq_remote as d

pytestmark = pytest.mark.skipif(d.tsx_bin() is None, reason="tsx not installed (npm ci) and DQ_TSX not set")

CASES = d.load_cases()


@pytest.fixture(scope="module")
def outs():
    return dict(zip([c["id"] for c in CASES], d.run([c["record"] for c in CASES])))


def _view(o):
    return {"status": o["status"], "countries": [x["code"] for x in o["countries"] or []], "regions": [x["region"] for x in o["regions"] or []],
            "timezones": [{k: x[k] for k in ("kind", "offsetMinutes", "fromOffsetMinutes", "toOffsetMinutes", "overlapHours") if k in x} for x in o["timezones"] or []],
            "worldwide": bool(o["worldwide"]), "ambiguous": [a["reason"] for a in o["ambiguous"]],
            "flags": sorted(f["code"] for f in o["flags"]), "reason": o["reason"]}


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_case_matches_pinned_behavior(case, outs):
    o = outs[case["id"]]
    assert _view(o) == case["expect"]
    assert d.honesty_violations(case["record"], o) == []


def test_required_categories_present():
    assert {"explicit_country", "region_group", "timezone_range", "bare_remote", "conflicting"} <= {c["category"] for c in CASES}


def test_bare_remote_is_null_with_reason(outs):
    o = outs["bare-remote"]
    assert o["status"] == "unknown" and o["reason"] == "scope not stated"
    assert o["countries"] is o["regions"] is o["timezones"] is o["worldwide"] is None


def test_regions_are_never_expanded(outs):
    o = outs["region-emea"]
    assert o["countries"] is None and o["regions"][0]["region"] == "EMEA"
    assert o["regions"][0]["quote"] == "Remote - EMEA"


def test_every_item_quotes_its_source(outs):
    o = outs["explicit-country-description"]
    assert [(c["code"], c["field"]) for c in o["countries"]] == [("DE", "description"), ("PL", "description")]
    assert all("based in Germany or Poland" in c["quote"] for c in o["countries"])


def test_conflicts_keep_all_evidence(outs):
    f = outs["conflict-worldwide-vs-country"]["flags"][0]
    assert f["code"] == "conflicting_countries" and {e["matched"] for e in f["evidence"]} >= {"Worldwide", "Canada"}


# ---- mutation tests: fabricated values must fail the honesty check
def test_mutant_defaulting_bare_remote_to_worldwide_is_caught(outs):
    case = next(c for c in CASES if c["id"] == "bare-remote")
    o = copy.deepcopy(outs["bare-remote"])
    o.update(status="worldwide", reason=None, worldwide=[{"field": "location", "quote": "Remote", "matched": "Remote"}])
    assert d.honesty_violations(case["record"], o)


def test_mutant_expanding_region_into_countries_is_caught(outs):
    case = next(c for c in CASES if c["id"] == "region-emea")
    o = copy.deepcopy(outs["region-emea"])
    o["countries"] = [{"code": "DE", "field": "location", "quote": "Remote - EMEA", "matched": "EMEA"}]
    assert d.honesty_violations(case["record"], o)


def test_mutant_inventing_a_country_quote_is_caught(outs):
    case = next(c for c in CASES if c["id"] == "bare-remote")
    o = copy.deepcopy(outs["bare-remote"])
    o.update(status="countries", reason=None, countries=[{"code": "US", "field": "location", "quote": "Remote - US", "matched": "US"}])
    assert d.honesty_violations(case["record"], o)


def test_unknown_without_reason_is_caught(outs):
    o = copy.deepcopy(outs["bare-remote"])
    o["reason"] = None
    assert d.honesty_violations(next(c for c in CASES if c["id"] == "bare-remote")["record"], o)


def test_repo_corpus_counts():
    assert d.summarize(d.run(d.corpus_records())) == {"records": 27, "status": {"countries": 4, "unknown": 23}, "flags": {}}
