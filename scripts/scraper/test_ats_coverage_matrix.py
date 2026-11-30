"""Offline tests for ats_coverage_matrix. Uses #933/#937 functions to build proposals and shard plans, so the analyzer
is tested against the exact fields they emit. No network, no registry write, no UI, no SQL."""

from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from scripts.scraper import ats_coverage_matrix as acm
from scripts.scraper import ingest_scale_plan as isp
from scripts.scraper import verified_board_pipeline as vbp

REPO = Path(__file__).resolve().parent.parent.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "ats_coverage_matrix"
DATE = "2026-11-30"
V = "sheet-export-v1"


def row(n, name, website="", known="", **kw):
    return {"source_row": n, "company_name": name, "website_url": website, "known_ats_url": known, "source_version": V, **kw}


def ev(n, provider, token, url):
    return {"source_row": n, "provider": provider, "token": token, "board_url": url, "http_status": 200, "sample_job_count": 4, "evidence_kind": "fixture"}


def analyze(rows, evidence=(), registry=(), **kw):
    waves = vbp.run_pipeline(rows, list(evidence), checked_at="2026-11-30T00:00:00Z")["waves"]
    return acm.analyze(rows, waves=waves, registry=list(registry), analysis_date=DATE, **kw)


def company(r, n):
    return next(c for c in r["companies"] if c["source_row"] == n)


def country_row(r, code):
    return next(c for c in r["row13"]["countries"] if c["country"] == code)


class CountryTests(unittest.TestCase):
    def test_explicit_country_and_code_normalize_deterministically(self):
        r = analyze([row(2, "A", "a.com", country_code=" in "), row(3, "B", "b.com", country="India"), row(4, "C", "c.com", country="united kingdom"),
                     row(5, "D", "d.com", country_code="UK"), row(6, "E", "e.com", country="IN", country_code="in")])
        self.assertEqual([company(r, n)["country"] for n in range(2, 7)], ["IN", "IN", "GB", "GB", "IN"])
        self.assertEqual(company(r, 2)["country_evidence"], [{"field": "country_code", "raw": " in "}])
        self.assertEqual(company(r, 6)["country_status"], "explicit")

    def test_missing_or_conflicting_country_stays_unknown_or_conflicting(self):
        r = analyze([row(2, "A", "a.com"), row(3, "B", "b.com", country="India", country_code="US"), row(4, "C", "c.com", country="Atlantis")])
        self.assertEqual([(company(r, n)["country"], company(r, n)["country_status"]) for n in (2, 3, 4)],
                         [("UNKNOWN", "missing"), ("CONFLICTING", "conflicting"), ("UNKNOWN", "unrecognized_value")])
        self.assertEqual(company(r, 3)["country_evidence"], [{"field": "country", "raw": "India"}, {"field": "country_code", "raw": "US"}])

    def test_tld_domain_language_logo_and_name_never_create_country(self):
        r = analyze([row(2, "Berlin Deutschland GmbH", "https://firma.de/karriere", language="de", logo_url="https://cdn.de/logo-de.png",
                         headquarters="Berlin, Germany", location="Munich")])
        c = company(r, 2)
        self.assertEqual((c["country"], c["country_status"], c["country_evidence"]), ("UNKNOWN", "missing", []))

    def test_unknown_country_is_reported_separately(self):
        r = analyze([row(2, "A", "a.com", country_code="IN"), row(3, "B", "b.com"), row(4, "C", "c.co.in")])
        self.assertEqual(r["unknown_country"], {"companies": 2, "source_rows": [3, 4]})
        self.assertEqual(country_row(r, "IN")["custom_page"], 1)
        self.assertEqual(country_row(r, "UNKNOWN")["custom_page"], 2)


class InventoryTests(unittest.TestCase):
    ROWS = [row(2, "Ver", known="https://boards.greenhouse.io/ver", country_code="IN"),
            row(3, "Unv", known="https://jobs.lever.co/unv", country_code="IN"),
            row(4, "Uns", "https://uns.workable.com", country_code="IN"),
            row(5, "Cus", "https://cus.com/careers", country_code="IN"),
            row(6, "Dup", "https://www.cus.com", country_code="US"),
            row(7, "Reg", known="https://jobs.ashbyhq.com/reg", country_code="IN")]

    def run_(self):
        return analyze(self.ROWS, [ev(2, "greenhouse", "ver", "https://boards.greenhouse.io/ver"), ev(7, "ashby", "reg", "https://jobs.ashbyhq.com/reg")],
                       registry=[{"ats": "ashby", "token": "reg"}])

    def test_categories_land_in_separate_counts(self):
        r = self.run_()
        india = country_row(r, "IN")
        self.assertEqual({k: india[k] for k in acm.COUNT_FIELDS}, {
            "verified_supported": 1, "already_registered": 1, "unverified_candidate": 1, "in_shard_plan": 0, "unsupported_ats": 1,
            "custom_page": 1, "ats_incomplete": 0, "conflicting_ats": 0, "invalid_input": 0, "excluded_duplicate": 0})
        self.assertEqual(country_row(r, "US")["excluded_duplicate"], 1)
        cells = {(c["source"], c["country"]): c for c in r["matrix"]}
        self.assertEqual(cells[("greenhouse", "IN")]["verified_supported"], 1)
        self.assertEqual(cells[("workable", "IN")]["unsupported_ats"], 1)
        self.assertEqual(cells[("custom", "IN")]["custom_page"], 1)
        self.assertEqual(cells[("duplicate", "US")]["excluded_duplicate"], 1)

    def test_registry_board_is_not_double_counted_as_new(self):
        r = self.run_()
        self.assertEqual(company(r, 7)["inventory_class"], "already_registered")
        self.assertEqual(sum(c["verified_supported"] for c in r["matrix"]), 1)
        self.assertEqual(r["row02"]["counts"]["verified_supported_new"], 1)

    def test_shard_plan_membership_is_counted_separately(self):
        rows = self.ROWS[:2]
        evidence = [ev(2, "greenhouse", "ver", "https://boards.greenhouse.io/ver")]
        waves = vbp.run_pipeline(rows, evidence, checked_at="2026-11-30T00:00:00Z")["waves"]
        plan = isp.plan_ingest(waves, registry=[], health={}, fetch_events=[], arrivals=[], provider_policy={},
                               policy={"reference_time": "2026-11-30T12:00:00+00:00"})
        r = acm.analyze(rows, waves=waves, registry=[], shard_plan=plan, analysis_date=DATE)
        self.assertEqual((country_row(r, "IN")["in_shard_plan"], country_row(r, "IN")["verified_supported"]), (1, 1))


class PatternTests(unittest.TestCase):
    ROWS = [row(2, "A", "https://a.com/careers"), row(3, "B", "https://b.io/careers/eng"), row(4, "C", "https://c.workable.com"),
            row(5, "D", "https://d.workable.com/j/1"), row(6, "E", "https://e.workable.com"), row(7, "F", "https://f.com"),
            row(8, "G", "https://g.com"), row(9, "H", "https://careers.h.com"), row(10, "I", "https://acme-lever.co/x"),
            row(11, "J", "https://j-lever.co/y")]

    def test_patterns_group_and_sort_by_count_then_pattern(self):
        r = analyze(self.ROWS)
        self.assertEqual([(g["pattern"], g["count"]) for g in r["row76"]["pattern_groups"]], [
            ("ats:workable", 3), ("<domain>/", 2), ("<domain>/careers", 2), ("lookalike_ats_host", 2), ("careers.<domain>/", 1)])

    def test_adapter_candidates_need_repeated_explicit_evidence_and_keep_rows(self):
        r = analyze(self.ROWS)
        cands = r["row76"]["adapter_candidates"]
        self.assertEqual([c["pattern"] for c in cands], ["ats:workable", "<domain>/careers"])
        w = cands[0]
        self.assertEqual(set(w), {"pattern", "example_source_rows", "observed_url_shapes", "provider_family", "count", "confidence",
                                  "unknowns", "required_fixture_cases", "adapter_built", "works_live", "contract_version"})
        self.assertEqual((w["example_source_rows"], w["provider_family"], w["count"], w["confidence"], w["adapter_built"], w["works_live"]),
                         ([4, 5, 6], "workable", 3, "vendor_host_repeated", False, "unknown"))
        self.assertEqual(w["observed_url_shapes"], ["<sub>.workable.com/", "<sub>.workable.com/j/*"])
        self.assertEqual(cands[1]["provider_family"], None)
        self.assertEqual(cands[1]["observed_url_shapes"], ["<domain>/careers", "<domain>/careers/*"])
        self.assertIn("404_removed_board", w["required_fixture_cases"])
        reasons = {g["pattern"]: g["candidate_reason"] for g in r["row76"]["pattern_groups"]}
        self.assertEqual(reasons, {"ats:workable": "repeated_explicit_url_evidence", "<domain>/careers": "repeated_explicit_url_evidence",
                                   "<domain>/": "no_career_path_evidence", "lookalike_ats_host": "lookalike_host_not_an_adapter",
                                   "careers.<domain>/": "below_threshold"})

    def test_one_off_custom_url_needs_caller_threshold(self):
        rows = [row(2, "H", "https://careers.h.com")]
        self.assertEqual(analyze(rows)["row76"]["adapter_candidates"], [])
        self.assertEqual([c["pattern"] for c in analyze(rows, min_repeat=1)["row76"]["adapter_candidates"]], ["careers.<domain>/"])

    def test_custom_report_from_933_is_cross_checked(self):
        rows = self.ROWS
        report = vbp.run_pipeline(rows, [], checked_at="x")["custom_report"]
        self.assertEqual(analyze(rows, custom_report=report)["custom_report_check"], {"supplied": True, "matches": True, "differences": []})
        bad = [{**report[0], "count": 99}] + report[1:]
        check = analyze(rows, custom_report=bad)["custom_report_check"]
        self.assertEqual((check["matches"], check["differences"]), (False, [{"pattern": "ats:workable", "supplied": 99, "recomputed": 3}]))


class RowOutputTests(unittest.TestCase):
    def test_row13_marks_dropdown_and_sql_out_of_scope(self):
        r = analyze([row(2, "A", known="https://boards.greenhouse.io/a", country_code="IN")])
        self.assertEqual((r["row13"]["dropdown_action"], r["row13"]["sql"]), ("out_of_scope", "out_of_scope"))
        self.assertEqual([c["country"] for c in r["row13"]["countries"]], ["IN"])

    def test_row02_uses_supplied_export_labels_with_no_parity_claim(self):
        r = analyze([row(2, "A", known="https://boards.greenhouse.io/a", country_code="IN")], [ev(2, "greenhouse", "a", "https://boards.greenhouse.io/a")])
        r02 = r["row02"]
        self.assertEqual(r02["label"], "supplied_export_inventory")
        self.assertEqual(r02["export_versions"], [V])
        self.assertEqual(r02["not_claimed"], ["competitor_coverage", "live_unique_jobs", "percentage_parity", "jobs_target"])
        text = json.dumps(r02).lower()
        for banned in ("%", "percent\"", "parity\":", "competitor_coverage\":", "live_jobs"):
            self.assertNotIn(banned, text)

    def test_gap_summary_names_top_patterns_and_countries(self):
        rows = [row(2, "A", "https://a.workable.com", country_code="DE"), row(3, "B", "https://b.workable.com", country_code="DE"),
                row(4, "C", "https://c.com/careers", country_code="IN"), row(5, "D", "https://d.com/careers")]
        g = analyze(rows)["coverage_gap_summary"]
        self.assertEqual(g["top_unsupported_patterns"][:2], [{"pattern": "<domain>/careers", "count": 2}, {"pattern": "ats:workable", "count": 2}])
        self.assertEqual(g["countries_by_gap"][0], {"country": "DE", "unsupported_or_custom": 2})
        self.assertEqual(g["unknown_country_companies"], 1)
        self.assertIs(g["live_coverage_claim"], False)

    def test_negative_control_counts_and_patterns_never_prove_live_coverage_or_adapter(self):
        rows = [row(i, f"Co{i}", f"https://co{i}.workable.com", country_code="IN") for i in range(2, 502)]
        r = analyze(rows)
        self.assertIs(r["live_coverage_claim"], False)
        self.assertIs(r["coverage_gap_summary"]["live_coverage_claim"], False)
        cand = r["row76"]["adapter_candidates"][0]
        self.assertEqual((cand["count"], cand["adapter_built"], cand["works_live"]), (500, False, "unknown"))
        forged = {**cand, "works_live": True}
        with self.assertRaises(AssertionError):
            self.assertEqual(forged["works_live"], "unknown")

    def test_cli_writes_only_to_out_dir(self):
        registry = REPO / "data" / "ats-company-registry.json"
        before = hashlib.sha256(registry.read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            code = acm.main(["--csv", str(FIXTURES / "companies.csv"), "--company-col", "Company", "--website-col", "Website",
                             "--known-ats-col", "Known ATS URL", "--country-col", "Country", "--country-code-col", "Country Code",
                             "--source-version", V, "--waves", str(FIXTURES / "wave_001.json"), "--registry", str(FIXTURES / "registry.json"),
                             "--analysis-date", DATE, "--out-dir", tmp])
            self.assertEqual(code, 0)
            self.assertEqual(sorted(p.name for p in Path(tmp).iterdir()), ["ats_coverage_matrix.json"])
        self.assertEqual(hashlib.sha256(registry.read_bytes()).hexdigest(), before)
        with self.assertRaises(acm.MatrixError):
            acm.write_matrix(analyze([]), REPO / "data")


if __name__ == "__main__":
    unittest.main()
