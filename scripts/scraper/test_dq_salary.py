"""Tests for scripts/analysis/dq_salary.py (Pack 5 A-1, row 21), run by the existing CI pytest step."""
import copy

import pytest

from scripts.analysis import dq_salary as d

CASES = d.load_cases()


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_case(case):
    out = d.evaluate(case["record"])
    assert sorted(f["code"] for f in out["flags"]) == case["expect"]["flags"]
    assert out["stated"] == case["expect"]["stated"]
    assert out["magnitude"] == case["expect"]["magnitude"]
    assert d.honesty_violations(case["record"], out) == []
    assert all(f["reason"] and isinstance(f["evidence"], dict) for f in out["flags"])


def test_required_categories_present():
    assert {"clean", "swapped", "hourly_label_yearly_amount", "missing_period", "mixed_currency"} <= {c["category"] for c in CASES}


def test_evidence_carries_the_numbers():
    out = d.evaluate({"salary_min": 150000, "salary_max": 120000, "currency": "USD"})
    assert out["flags"][0]["evidence"] == {"salary_min": 150000, "salary_max": 120000}


def test_missing_period_is_never_guessed_even_when_amount_fits_one_period():
    out = d.evaluate({"salary_min": 45, "salary_max": 65, "currency": "USD"})
    assert out["stated"]["period"] is None and out["magnitude"] is None
    assert any("never guessed" in n for n in out["notes"])


def test_evaluator_does_not_mutate_input():
    rec = copy.deepcopy(CASES[4]["record"])
    d.evaluate(rec)
    assert rec == CASES[4]["record"]


# ---- mutation tests: fabricated defaults must be caught
@pytest.mark.parametrize("field,fake", [("period", "yearly"), ("currency", "USD"), ("min", 0), ("max", 100000)])
def test_honesty_check_catches_fabricated_defaults(field, fake):
    rec = {"id": "m", "salary_min": 90000, "salary_max": None, "currency": None, "salary_period": None}
    out = d.evaluate(rec)
    assert d.honesty_violations(rec, out) == []
    out["stated"][field] = fake
    assert d.honesty_violations(rec, out), f"fabricated {field}={fake!r} went unnoticed"


def test_honesty_check_catches_db_default_yearly():
    rec = {"salary_min": 90000, "salary_max": 110000, "currency": "USD", "salary_period": "yearly", "salary_period_stated": False}
    out = d.evaluate(rec)
    out["stated"]["period"] = "yearly"
    assert d.honesty_violations(rec, out)


def test_mutant_that_defaults_currency_is_caught(monkeypatch):
    real = d.evaluate

    def mutant(rec):
        return real({**rec, "currency": rec.get("currency") or "USD"})

    monkeypatch.setattr(d, "evaluate", mutant)
    case = next(c for c in CASES if c["id"] == "currency-not-stated")
    out = d.evaluate(case["record"])
    assert out["stated"] != case["expect"]["stated"] and d.honesty_violations(case["record"], out)


def test_thresholds_are_iso_and_ordered():
    for cur, b in d.CONFIG["bounds"].items():
        assert cur in d.ISO4217
        assert all(b[p][0] < b[p][1] for p in d.PERIODS)


def test_repo_corpus_report_counts():
    r = d.report()["repo_corpus"]
    # #1072 canary raw: 210000/160000 "Hourly rate" (swapped + label conflict); 50000/0 MXN; 0/65000 USD; plus 1 clean connector row.
    assert r == {"records": 4, "flagged": 3, "flags": {"label_amount_conflict": 1, "swapped_min_max": 2, "zero_amount": 2}}
