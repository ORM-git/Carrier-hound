"""Offline tests for the row 51 audit and the activation gates. No network, no writes outside a temp dir."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.scraper import activation_preflight as ap
from scripts.scraper import fetch_aggregators_and_india as agg


def _state(hits, path, needle, source):
    found = [h["state"] for h in hits if h["path"] == path and h["source"] == source and needle in h["evidence"]]
    assert found, f"no {source} hit in {path} containing {needle!r}"
    return found[0]


class RepoAuditTests(unittest.TestCase):
    """Exact file/evidence states in this checkout."""

    @classmethod
    def setUpClass(cls):
        cls.report = ap.scan()
        cls.hits = cls.report["hits"]

    def test_no_active_code_path_for_linkedin_indeed_jobspy(self):
        for source in ("linkedin", "indeed", "jobspy"):
            self.assertEqual(self.report["summary"][source]["counts"]["active_code_path"], 0, source)
            self.assertEqual(self.report["summary"][source]["overall"], "disabled", source)
        self.assertEqual(self.report["scope_missing"], [])
        self.assertIsNone(self.report["legal_conclusion"])
        self.assertEqual(self.report["requests_made"], 0)

    def test_board_config_mentions_are_not_provider_paths(self):
        """A board config names employers. Only a provider type or a provider host is a path to that source."""
        entries = [
            # An employer syndicating through Greenhouse whose NAME mentions the source: not a LinkedIn path.
            {"id": "greenhouse-talon-one", "name": "Talon.One LinkedIn Jobs", "type": "greenhouse", "target": "talonone", "enabled": True},
            # An employer whose SLUG mentions it: still not a LinkedIn path.
            {"id": "greenhouse-teneo", "name": "Teneo", "type": "greenhouse", "target": "teneo-linkedin-jobs", "enabled": True},
            # A real LinkedIn target on the provider's own host: this IS a path to that source and must fail closed.
            {"id": "wpjobs-linkedin", "name": "Some Employer", "type": "wpjobs", "target": "www.linkedin.com/jobs", "enabled": True},
            # A real provider type: also fails closed.
            {"id": "linkedin-direct", "name": "LinkedIn", "type": "linkedin", "target": "acme", "enabled": True},
        ]
        text = json.dumps(entries, indent=2) + "\n"
        hits = ap.classify_file("scripts/config/companies-scheduled.json", text)
        by_line = {h["line"]: h for h in hits if h["source"] == "linkedin"}
        def line_of(needle: str) -> int:
            return next(n for n, l in enumerate(text.splitlines(), 1) if needle in l)
        self.assertEqual(by_line[line_of('"Talon.One LinkedIn Jobs"')]["state"], "not_a_source",
                         "an employer whose name mentions LinkedIn is not a LinkedIn code path")
        self.assertEqual(by_line[line_of('"teneo-linkedin-jobs"')]["state"], "not_a_source",
                         "an employer whose slug mentions LinkedIn is not a LinkedIn code path")
        self.assertEqual(by_line[line_of('"www.linkedin.com/jobs"')]["state"], "active_code_path",
                         "a target on linkedin.com is a real LinkedIn path and must still fail closed")
        self.assertEqual(by_line[line_of('"linkedin-direct"')]["state"], "active_code_path",
                         "a linkedin provider type is a real LinkedIn path and must still fail closed")

    def test_exact_states_by_file(self):
        h = self.hits
        fa = "scripts/scraper/fetch_aggregators_and_india.py"
        self.assertEqual(_state(h, fa, "BLOCKED_JOBSPY_SITES: frozenset", "linkedin"), "disabled")
        self.assertEqual(_state(h, fa, "async def fetch_jobspy_india(", "jobspy"), "disabled")
        self.assertEqual(_state(h, fa, "# Source policy: no LinkedIn", "indeed"), "comment_or_docs")
        self.assertEqual(_state(h, fa, "Query LinkedIn Guest", "linkedin"), "comment_or_docs")  # docstring
        self.assertEqual(_state(h, "scripts/scraper/requirements.txt", "python-jobspy==", "jobspy"), "disabled")
        self.assertEqual(_state(h, "scripts/scraper/run_ingestion.py", 'return lambda: fetch_jobspy_india()', "jobspy"), "disabled")
        self.assertEqual(_state(h, "scripts/utils/polite-fetch.ts", "'indeed.com'", "indeed"), "disabled")
        self.assertEqual(_state(h, "scripts/scraper/intake_triage.py", '"linkedin.com"', "linkedin"), "disabled")
        self.assertEqual(_state(h, "src/lib/jobs/sourcePolicy.ts", "HIDDEN_SOURCE_TYPE", "jobspy"), "disabled")
        self.assertEqual(_state(h, "scripts/scraper/enrichment.py", '"linkedin"', "linkedin"), "not_a_source")
        self.assertEqual(_state(h, "scripts/scraper/test_jobspy_policy.py", "JobSpy", "jobspy"), "fixture_or_test")
        self.assertEqual(_state(h, "SOURCES.md", "LinkedIn", "linkedin"), "comment_or_docs")
        self.assertEqual(_state(h, ".github/workflows/ci.yml", "python-jobspy", "jobspy"), "comment_or_docs")
        self.assertFalse([x for x in h if x["path"] in ap.SELF])


class ClassificationTests(unittest.TestCase):
    """Comments, docs, fixtures, disabled and active code stay separate."""

    def test_states_are_not_collapsed(self):
        gate = [{"kind": "runtime", "check": lambda: True, "reason": "gate", "paths": ("pkg/gated.py",)},
                {"kind": "block", "path": "pkg/deny.ts", "marker": "DENY", "reason": "deny"}]
        cases = {
            ("docs/x.md", "LinkedIn rows\n"): ["comment_or_docs"],
            ("pkg/test_x.py", 'URL = "linkedin"\n'): ["fixture_or_test"],
            ("pkg/fixtures/x.json", '{"site": "linkedin"}\n'): ["fixture_or_test"],
            ("pkg/gated.py", 'URL = "linkedin"\n'): ["disabled"],
            # inside the deny-list block -> disabled; a fetch after the block -> active
            ("pkg/deny.ts", "const DENY = [\n  'linkedin.com',\n];\nfetch('https://linkedin.com');\n"): ["disabled", "active_code_path"],
            # docstring, inline comment, then real code
            ("pkg/open.py", '"""About LinkedIn."""\nx = 1  # linkedin note\nURL = "https://linkedin.com/jobs"\n'):
                ["comment_or_docs", "comment_or_docs", "active_code_path"],
            ("pkg/w.yml", "# uses linkedin\nrun: linkedin-sync\n"): ["comment_or_docs", "active_code_path"],
        }
        for (path, text), want in cases.items():
            self.assertEqual([x["state"] for x in ap.classify_file(path, text, gate)], want, path)

    def test_runtime_gate_failing_turns_jobspy_code_active(self):
        with patch.object(agg, "BLOCKED_JOBSPY_SITES", frozenset({"linkedin", "naukri"})):
            report = ap.scan(scope=("scripts/scraper/fetch_aggregators_and_india.py",))
        self.assertGreater(report["summary"]["jobspy"]["counts"]["active_code_path"], 0)
        self.assertEqual(report["summary"]["jobspy"]["overall"], "active_code_path")

    def test_absent_and_missing_scope(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "a.py").write_text("x = 1\n", encoding="utf-8")
            report = ap.scan(Path(d), ("a.py", "gone"), gates=[])
        self.assertEqual({v["overall"] for v in report["summary"].values()}, {ap.ABSENT})
        self.assertEqual(report["scope_missing"], ["gone"])


class GateTests(unittest.TestCase):
    APPROVAL = {"approved_by": "owner", "approved_at": "2026-12-01", "approval_ref": "issue-1"}
    REAL_RUN = {"kind": ap.REAL_EXPORT_KIND, "company_rows": 16000, "matrix_contract_version": "ats-coverage-matrix-v1"}

    def test_merge_order(self):
        self.assertEqual(ap.MERGE_ORDER, (883, 933, 937, 939))

    def test_owner_actions_are_separate_from_code_checks(self):
        self.assertTrue(ap.CODE_CHECKS and ap.OWNER_GATES)
        self.assertFalse(set(ap.CODE_CHECKS) & set(ap.OWNER_GATES.values()))
        for g in ("registry_write", "workflow_change", "alert_delivery", "adapter_build", "country_rollout", "live_verification_wave"):
            self.assertIn(g, ap.OWNER_GATES)

    def test_every_gate_blocked_without_owner_approval(self):
        for g in ap.OWNER_GATES:
            r = ap.gate_status(g)
            self.assertEqual(r["status"], "blocked", g)
            self.assertIn("owner_approval", r["missing"])
            self.assertFalse(r["performed_here"])

    def test_approval_must_name_this_gate_and_be_complete(self):
        self.assertEqual(ap.gate_status("registry_write", {"owner_approval": {**self.APPROVAL, "gate": "workflow_change"}})["status"], "blocked")
        self.assertEqual(ap.gate_status("registry_write", {"owner_approval": {**self.APPROVAL, "gate": "registry_write", "approval_ref": " "}})["status"], "blocked")
        ok = ap.gate_status("registry_write", {"owner_approval": {**self.APPROVAL, "gate": "registry_write"}})
        self.assertEqual(ok["status"], "approved_for_owner_execution")
        self.assertFalse(ok["performed_here"])

    def test_adapter_needs_real_export_and_approval_and_is_never_built(self):
        cand = {"pattern": "ats:workable"}
        approval = {"owner_approval": {**self.APPROVAL, "gate": "adapter_build"}}
        self.assertEqual(ap.adapter_candidate_status(cand)["gate"]["missing"], ["owner_approval", "supplied_export_run"])
        self.assertEqual(ap.adapter_candidate_status(cand, approval)["gate"]["missing"], ["supplied_export_run"])
        fixture_run = {**approval, "supplied_export_run": {**self.REAL_RUN, "kind": "fixture"}}
        self.assertEqual(ap.adapter_candidate_status(cand, fixture_run)["gate"]["status"], "blocked")
        self.assertEqual(ap.adapter_candidate_status(cand, {"supplied_export_run": self.REAL_RUN})["gate"]["status"], "blocked")
        full = ap.adapter_candidate_status(cand, {**approval, "supplied_export_run": self.REAL_RUN})
        self.assertEqual(full["gate"]["status"], "approved_for_owner_execution")
        self.assertFalse(full["adapter_built"])
        self.assertEqual(full["works_live"], "unknown")
        self.assertEqual(ap.ADAPTER_APPROVAL_TEMPLATE, ("pattern", "sample_source_rows", "url_shapes", "vendor_evidence",
                                                        "fixture_cases", "rate_limit_rules", "failure_behavior", "rollback"))

    def test_negative_control_offline_evidence_never_authorizes(self):
        noise = {"url_pattern": "<domain>/careers", "fixture_count": 200, "docs_mention": "SOURCES.md",
                 "offline_tests_passed": True, "supplied_export_run": {**self.REAL_RUN, "kind": "fixture"}}
        for g in ap.OWNER_GATES:
            r = ap.gate_status(g, dict(noise))
            self.assertEqual(r["status"], "blocked", g)
            for k in ("url_pattern", "fixture_count", "docs_mention", "offline_tests_passed"):
                self.assertIn(k, r["ignored_evidence"])


class Row53Tests(unittest.TestCase):
    MATRIX = {
        "contract_version": "ats-coverage-matrix-v1", "analysis_date": "2026-11-30",
        "row13": {"countries": [
            {"country": "IN", "verified_supported": 1, "already_registered": 0, "unverified_candidate": 1, "unsupported_ats": 0,
             "custom_page": 0, "ats_incomplete": 0, "conflicting_ats": 0},
            {"country": "US", "verified_supported": 0, "already_registered": 0, "unverified_candidate": 0, "unsupported_ats": 2,
             "custom_page": 0, "ats_incomplete": 0, "conflicting_ats": 0},
            {"country": "UNKNOWN", "custom_page": 1},
        ]},
        "coverage_gap_summary": {"unknown_country_companies": 1, "conflicting_country_companies": 0},
    }

    def test_licensing_unresolved_and_no_coverage_claim(self):
        p = ap.row53_packet(self.MATRIX)
        self.assertFalse(p["procurement_complete"] or p["country_coverage_claim"] or p["live_coverage_claim"])
        self.assertEqual({r["licensing_procurement"] for r in p["countries"]}, {"unresolved"})
        self.assertEqual({r["decision"] for r in p["countries"]}, {"pending_owner"})
        self.assertEqual({r["live_job_total"] for r in p["countries"]}, {"not_measured"})
        by = {r["country"]: r for r in p["countries"]}
        self.assertEqual(by["US"]["missing_source_coverage"], 2)
        self.assertEqual(by["UNKNOWN"]["country_field_quality"], "missing_or_unrecognized")
        self.assertEqual(p["unknown_country_companies"], 1)

    def test_wrong_contract_refused(self):
        with self.assertRaises(ValueError):
            ap.row53_packet({**self.MATRIX, "contract_version": "other"})


if __name__ == "__main__":
    unittest.main()
