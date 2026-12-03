"""Row 26: tests for scripts/analysis/extract_description.py (lives here so the existing CI pytest job runs it)."""
import copy
import json

import pytest

from scripts.analysis import extract_description as ed

CASES = {c["id"]: c["description"] for c in json.loads((ed.FIXTURES / "extract_description_cases.json").read_text(encoding="utf-8"))}


def run(case_id):
    report = ed.evaluate(case_id, "test", CASES[case_id])
    assert ed.verify(report) == []
    return report


def texts(report, section):
    return [i["text"] for i in report["sections"].get(section, [])]


def test_clean_multi_section():
    r = run("case:multi-section")
    assert r["split"] == "split" and r["unsplit_reason"] is None
    assert texts(r, "about") == ["We build payroll software for small shops."]
    assert texts(r, "responsibilities") == ["Build billing APIs", "Review code"]
    assert texts(r, "requirements") == ["3+ years of Python", "Fluent English"]
    assert texts(r, "benefits") == ["Remote work", "Health insurance"]
    assert r["boilerplate"] == [] and r["markup"]["tags"] == 0


def test_html_residue_is_reported_and_cleaned():
    r = run("case:html-residue")
    assert r["markup"]["escaped_tags"] > 0 and r["markup"]["script_style_blocks"] == 1
    assert r["markup"]["residual_after_clean"] == []
    assert texts(r, "requirements") == ["SQL & dbt", "Airflow"]
    assert "track()" not in json.dumps(r)


def test_boilerplate_reported_with_matched_string_and_kept_out_of_sections():
    r = run("case:boilerplate")
    kinds = {(b["kind"], b["match"]) for b in r["boilerplate"]}
    assert ("eeo", "equal opportunity employer") in kinds
    assert ("cookie", "We use cookies") in kinds
    assert ("legal", "Privacy Notice") in kinds
    assert texts(r, "responsibilities") == ["Own the data platform"]
    assert set(r["sections"]) == {"responsibilities"}


@pytest.mark.parametrize("case_id,reason", [
    ("case:no-headings", "no explicit heading markers"),
    ("case:heading-without-items", "headings present but no items under them"),
    ("case:empty", "no description in source"),
])
def test_unsplittable_cases_carry_a_reason(case_id, reason):
    r = run(case_id)
    assert r["split"] == "unsplit" and r["sections"] == {} and r["unsplit_reason"] == reason


def test_repo_ats_fixtures_report_honestly():
    reports = [ed.evaluate(*rec) for rec in ed.fixture_records()]
    assert all(ed.verify(r) == [] for r in reports)
    ats = [r for r in reports if not r["id"].startswith("case:")]
    assert len(ats) == 6
    # Real fixtures carry script/style markup and no explicit headings we recognise: nothing may be invented.
    with_text = [r for r in ats if r["markup"]]
    assert sum(r["markup"]["script_style_blocks"] for r in with_text) >= 3
    assert all(r["markup"]["residual_after_clean"] == [] for r in with_text)
    assert all(r["split"] == "unsplit" and r["unsplit_reason"] for r in ats)


# Mutation tests: a splitter that fabricates sections must be caught by verify().
def test_mutation_fabricated_section_on_unheaded_text_fails():
    r = run("case:no-headings")
    bad = copy.deepcopy(r)
    bad["sections"] = {"requirements": [{"text": "five years of experience", "line": 0, "heading_line": 0}]}
    bad["split"], bad["unsplit_reason"] = "split", None
    assert ed.verify(bad)


def test_mutation_invented_item_text_fails():
    bad = copy.deepcopy(run("case:multi-section"))
    bad["sections"]["requirements"].append({"text": "Kubernetes", "line": 8, "heading_line": 7})
    assert any("Kubernetes" in e for e in ed.verify(bad))


def test_mutation_relabelled_section_fails():
    bad = copy.deepcopy(run("case:multi-section"))
    bad["sections"]["preferred"] = bad["sections"].pop("benefits")
    assert any("no explicit heading" in e for e in ed.verify(bad))


def test_mutation_loose_heading_rule_is_caught(monkeypatch):
    # A splitter that treats any line as a "requirements" heading would split prose; verify must refuse it.
    monkeypatch.setitem(ed.HEADINGS, "requirements", ed.re.compile(r"^anything", ed.re.I))
    r = ed.evaluate("x", "test", "Anything at all\n- 5 years Go")
    monkeypatch.undo()
    assert r["split"] == "split" and ed.verify(r)
