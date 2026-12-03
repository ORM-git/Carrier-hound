"""TS <-> Python parity for the Pack 1-2 evaluators (scripts/analysis/parity_check.py). Lives here so CI's pytest step runs it."""
import copy
import json

import pytest

from scripts.analysis import parity_check as pc

CASES = json.loads(pc.CASES.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def ts():
    return pc.ts_findings()


@pytest.fixture(scope="module")
def py():
    return pc.python_findings(CASES)


@pytest.mark.parametrize("row", sorted(pc.SOURCES))
def test_ts_and_python_findings_are_identical(row, ts, py):
    findings, mode = ts
    d = pc.diff(findings[row], py[row], row)
    assert d == [], f"{row} ({mode[row]}) drifted:\n" + "\n".join(d[:40])


def test_golden_matches_sources_and_inputs():
    golden = json.loads(pc.GOLDEN.read_text(encoding="utf-8"))
    assert golden["casesSha256"] == pc.cases_sha256()
    assert {r: (h["file"], h["pr"], h["sha"]) for r, h in golden["heads"].items()} == pc.SOURCES


def test_findings_are_substantive(py):
    # Guards against a parity pass that only compares empty reports.
    assert py["row20"]["summary"]["multiMemberGroups"] >= 3 and py["row20"]["summary"]["excluded"] >= 1
    assert sum(py["row38"]["counts"].values()) >= 10
    assert sum(py["row30"]["counts"].values()) >= 5
    assert py["row37"]["synthetic"]["leaks"] and sum(c["flagged"] for c in py["row34"]["classify"]) >= 3
    assert any(r["occupation"] for r in py["row24"]["synthetic"])
    assert any(f["value"] is not None for j in py["row84"]["synthetic"] for f in j["fields"].values())


def test_date_parse_divergence_is_pinned(ts, py):
    findings, _ = ts
    for probe, t, p in zip(pc.DATE_PROBES, findings["dateProbes"], py["dateProbes"]):
        if probe in pc.KNOWN_DATE_DIVERGENCE:
            assert t is not None and p is None, f"{probe}: divergence closed? update KNOWN_DATE_DIVERGENCE"
        else:
            assert t == p, f"Date.parse({probe!r}): ts={t} py={p}"
    assert not any(r["id"] == "x-non-iso" for r in CASES["row38"]["rows"])  # divergent inputs stay out of parity_cases


# Mutations: a drifted port (or TS) must produce a non-empty diff.
@pytest.mark.parametrize("row,mutate", [
    ("row20", lambda c: c["row20"]["policy"].update(borderlineMargin=0.5)),
    ("row38", lambda c: c["row38"]["params"].update(staleAfterHours=1)),
    ("row84", lambda c: c["row84"]["mapping"].pop("Quick Apply")),
    ("row24", lambda c: c["row24"]["map"]["seniorityLeading"].clear()),
])
def test_drifted_threshold_or_table_is_caught(row, mutate, ts):
    cases = copy.deepcopy(CASES)
    mutate(cases)
    assert pc.diff(ts[0][row], pc.python_findings(cases)[row], row)


@pytest.mark.parametrize("row,attr,value", [
    ("row37", "VENDOR_NAMES", ["greenhouse"]),
    ("row30", "SOURCE_FIELDS", {**pc.SOURCE_FIELDS, "industry": ["jsonld:Organization.industry"]}),
    ("row34", "AGENCY_RULES", pc.AGENCY_RULES[1:]),
])
def test_drifted_rule_constant_is_caught(row, attr, value, ts, monkeypatch):
    monkeypatch.setattr(pc, attr, value)
    assert pc.diff(ts[0][row], pc.python_findings(CASES)[row], row)


def test_diff_reports_paths():
    assert pc.diff({"a": [1, {"b": "x"}]}, {"a": [1, {"b": "y"}]}) == ['$.a[1].b: ts="x" py="y"']
    assert pc.diff([1], [1, 2]) == ["$: length ts=1 py=2"]
    assert pc.diff({"v": 1}, {"v": True}) != []
