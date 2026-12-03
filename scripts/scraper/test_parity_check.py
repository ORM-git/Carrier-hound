"""Pytest wiring for scripts/analysis/parity_check.py (TS <-> Python parity of the Pack 1-3 TS evaluators).
Lives here so the existing CI step `python -m pytest -q scripts/scraper/` runs it."""
import copy
import math

import pytest

from scripts.analysis import parity_check as pc


@pytest.mark.parametrize("row", pc.ROWS)
def test_python_reproduces_pinned_ts_output(row):
    diff = pc.check_pinned(row)
    assert diff == "", f"parity mismatch for row {row}:\n{diff}"


@pytest.mark.parametrize("row", pc.ROWS)
def test_live_ts_evaluator_matches_python(row):
    if not pc.live_available(row):
        pytest.skip(f"{pc.DRIVERS[row][0]} not in this checkout yet (its PR is unmerged) or tsx missing")
    diff = pc.check_live(row)
    assert diff == "", f"live parity mismatch for row {row}:\n{diff}"


@pytest.mark.parametrize("row,mutate", [
    ("38", lambda i: i["params"].update(staleAfterHours=1)),                          # threshold drift
    ("20", lambda i: i["policy"].update(similarityThreshold=0.99)),                   # threshold drift
    ("37", lambda i: i["denylist"]["vendorNames"].append("acme")),                    # rule drift
    ("30", lambda i: i["sourceFields"].update(industry=["jsonld:Organization.industry"])),
    ("24", lambda i: i["map"]["seniorityLeading"].append("data")),
])
def test_harness_reports_drift_with_a_diff(row, mutate):
    fx = pc.load_fixture(row)
    inputs = copy.deepcopy(fx["inputs"])
    mutate(inputs)
    actual = pc.PY[row](inputs)
    if pc._canon(actual) == pc._canon(fx["expected"]):
        pytest.fail(f"mutation did not change row {row} findings; harness would miss drift")
    assert pc.diff_report(fx["expected"], actual, f"row {row}").startswith("---")


def test_fixtures_record_their_ts_source():
    for row in pc.ROWS:
        fx = pc.load_fixture(row)
        assert fx["capturedFrom"]["head"] and fx["capturedFrom"]["pr"] and fx["evaluator"] == pc.DRIVERS[row][0]


def test_js_semantics_helpers():
    assert (pc.js_round(0.5), pc.js_round(2.5), pc.js_round(-0.5)) == (1, 3, 0)
    assert pc.js_date_parse("2026-12-03T00:00:00Z") == 1796256000000
    assert pc.js_date_parse("2026-02-30") == pc.js_date_parse("2026-03-02")  # V8 rolls the day over
    assert math.isnan(pc.js_date_parse("Dec 3 2026"))  # shortcut: legacy forms not emulated (documented)
    assert pc.js_string(5.0) == "5" and pc.js_json({"a": 1.0}) == '{"a":1}'
    assert pc.js_trim("  x ﻿") == "x"
