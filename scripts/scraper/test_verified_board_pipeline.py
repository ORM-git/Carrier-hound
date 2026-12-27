"""Offline tests for verified_board_pipeline. Fixtures only: no network, no registry, no workflow, no database."""

from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from scripts.scraper import verified_board_pipeline as vbp

REPO = Path(__file__).resolve().parent.parent.parent
REGISTRY = REPO / "data" / "ats-company-registry.json"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "verified_board_pipeline"
CHECKED_AT = "2026-11-30T00:00:00Z"
V = "sheet-export-2026-11-30"


def row(n, name, website="", known=""):
    return {"source_row": n, "company_name": name, "website_url": website, "known_ats_url": known, "source_version": V}


def ev(n, provider, token, url, status=200, count=3, kind="fixture", **extra):
    e = {"source_row": n, "provider": provider, "token": token, "board_url": url, "http_status": status,
         "sample_job_count": count, "evidence_kind": kind}
    e.update(extra)
    return {k: v for k, v in e.items() if v is not None}


def run(rows, evidence=(), **kw):
    return vbp.run_pipeline(rows, list(evidence), checked_at=CHECKED_AT, **kw)


def by_row(result, n):
    return next(c for c in result["companies"] if c["source_row"] == n)


def rec(result, n):
    return next(r for r in result["verification"]["records"] if r["source_row"] == n)


SUPPORTED = [
    row(2, "Acme", "https://acme.com", "https://boards.greenhouse.io/acme"),
    row(3, "Bolt", "https://jobs.lever.co/bolt"),
    row(4, "Cobalt", "cobalt.io", "https://jobs.ashbyhq.com/cobalt"),
    row(5, "Delta", "https://delta.com", "https://jobs.smartrecruiters.com/DeltaCorp"),
    row(6, "Echo", "https://echo.com", "https://echo.wd5.myworkdayjobs.com/en-US/EchoCareers"),
]


class DetectionTests(unittest.TestCase):
    def test_explicit_urls_for_five_supported_providers_are_candidates(self):
        r = run(SUPPORTED)
        got = {c["source_row"]: (c["bucket"], [x["board_id"] for x in c["candidates"]]) for c in r["companies"]}
        self.assertEqual(got, {
            2: ("supported_candidate", ["greenhouse:acme"]),
            3: ("supported_candidate", ["lever:bolt"]),
            4: ("supported_candidate", ["ashby:cobalt"]),
            5: ("supported_candidate", ["smartrecruiters:DeltaCorp"]),
            6: ("supported_candidate", ["workday:echo/wd5/EchoCareers"]),
        })
        self.assertEqual(by_row(r, 6)["candidates"][0]["identifiers"], {"tenant": "echo", "wd_cluster": "wd5", "site": "EchoCareers"})
        self.assertEqual([p["board_id"] for b in r["plan"]["batches"] for p in b["entries"]],
                         ["ashby:cobalt", "greenhouse:acme", "lever:bolt", "smartrecruiters:DeltaCorp", "workday:echo/wd5/EchoCareers"])

    def test_marketing_or_custom_career_pages_go_to_custom_bucket_grouped_by_pattern(self):
        r = run([row(2, "Foxtrot", "https://foxtrot.com"), row(3, "Golf", "https://golf.com/careers"),
                 row(4, "Hotel", "https://careers.hotel.com"), row(5, "India", "https://india.co/careers/open-roles"),
                 row(6, "Juliet", "https://juliet.workable.com"), row(7, "Kilo", "https://acme-greenhouse.io/kilo")])
        self.assertEqual([by_row(r, n)["bucket"] for n in range(2, 8)],
                         ["custom_or_unknown", "custom_or_unknown", "custom_or_unknown", "custom_or_unknown", "unsupported_ats", "custom_or_unknown"])
        self.assertTrue(all(not by_row(r, n)["candidates"] for n in range(2, 8)))
        self.assertEqual([(g["pattern"], g["count"], g["source_rows"]) for g in r["custom_report"]], [
            ("<domain>/careers", 2, [3, 5]),
            ("<domain>/", 1, [2]),
            ("ats:workable", 1, [6]),
            ("careers.<domain>/", 1, [4]),
            ("lookalike_ats_host", 1, [7]),
        ])

    def test_conflicting_ats_evidence_keeps_both(self):
        r = run([row(2, "Lima", "https://boards.greenhouse.io/lima", "https://jobs.lever.co/lima")],
                [ev(2, "greenhouse", "lima", "https://boards.greenhouse.io/lima")])
        c = by_row(r, 2)
        self.assertEqual(c["bucket"], "conflicting")
        self.assertEqual(sorted(x["board_id"] for x in c["candidates"]), ["greenhouse:lima", "lever:lima"])
        self.assertEqual([x["from_field"] for x in c["candidates"]], ["website_url", "known_ats_url"])
        self.assertEqual(rec(r, 2)["status"], "conflicting")
        self.assertEqual(len(rec(r, 2)["candidates"]), 2)
        self.assertEqual(r["waves"], [])
        self.assertEqual(r["plan"]["batches"], [])
        # Two evidence records for one board that disagree are also conflicting, both kept.
        two = run([SUPPORTED[0]], [ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/acme"),
                                   ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/acme", status=404, count=None)])
        self.assertEqual(rec(two, 2)["status"], "conflicting")
        self.assertEqual(len(rec(two, 2)["evidence"]), 2)


class VerificationTests(unittest.TestCase):
    def test_complete_evidence_verifies_with_full_record(self):
        r = run([SUPPORTED[0]], [ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/acme", count=12)])
        x = rec(r, 2)
        self.assertEqual({k: x[k] for k in ("contract_version", "provider", "token", "board_url", "company_name", "source_row",
                                            "source_version", "sample_job_count", "http_status", "checked_at", "status", "reason")}, {
            "contract_version": vbp.CONTRACT_VERSION, "provider": "greenhouse", "token": "acme",
            "board_url": "https://boards.greenhouse.io/acme", "company_name": "Acme", "source_row": 2, "source_version": V,
            "sample_job_count": 12, "http_status": 200, "checked_at": CHECKED_AT, "status": "verified", "reason": None})
        self.assertRegex(x["evidence_hash"], r"^[0-9a-f]{64}$")

    def test_missing_evidence_stays_unverified_with_reason(self):
        url = "https://boards.greenhouse.io/acme"
        cases = {
            "missing_provider": ev(2, None, "acme", url),
            "missing_token": ev(2, "greenhouse", None, url),
            "missing_http_status": ev(2, "greenhouse", "acme", url, status=None),
            "missing_sample_job_count": ev(2, "greenhouse", "acme", url, count=None),
            "missing_board_url": ev(2, "greenhouse", "acme", None),
            "zero_sample_jobs": ev(2, "greenhouse", "acme", url, count=0),
            "invalid_evidence_kind": ev(2, "greenhouse", "acme", url, kind="live_guess"),
        }
        for reason, e in cases.items():
            with self.subTest(reason=reason):
                x = rec(run([SUPPORTED[0]], [e]), 2)
                self.assertEqual(x["status"], "unverified")
                self.assertIn(reason, x["reason"])
        none = rec(run([SUPPORTED[0]]), 2)
        self.assertEqual((none["status"], none["reason"]), ("unverified", "no_evidence_supplied"))

    def test_404_and_429_do_not_stop_the_batch_or_verify(self):
        rows = SUPPORTED[:3]
        r = run(rows, [ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/acme", status=404, count=None),
                       ev(3, "lever", "bolt", "https://jobs.lever.co/bolt", status=429, count=None),
                       ev(4, "ashby", "cobalt", "https://jobs.ashbyhq.com/cobalt", count=7)])
        self.assertEqual([(rec(r, n)["status"], rec(r, n)["reason"]) for n in (2, 3, 4)], [
            ("unverified", "http_404_not_found"), ("unverified", "http_429_rate_limited_retry_later"), ("verified", None)])
        self.assertEqual(rec(r, 3)["retry"], {"retry": True, "cooldown_seconds": vbp.RETRY_POLICY["cooldown_seconds_after_429"]})
        self.assertEqual(rec(r, 2)["retry"], {"retry": False, "cooldown_seconds": None})
        self.assertEqual([x["board_id"] for w in r["waves"] for x in w["records"]], ["ashby:cobalt"])

    def test_cached_body_counts_usable_postings_with_the_connector_rules(self):
        body = json.dumps({"jobs": [{"id": 1, "title": "Engineer", "absolute_url": "https://boards.greenhouse.io/acme/jobs/1"},
                                    {"id": 2, "title": "", "absolute_url": "https://x.example/2"}]})
        x = rec(run([SUPPORTED[0]], [ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/acme", count=None,
                                        kind="cached_response", cached_body=body)]), 2)
        self.assertEqual((x["status"], x["sample_job_count"]), ("verified", 1))

    def test_dedupes_duplicate_domain_and_board_rows_without_alias_inference(self):
        r = run([row(2, "Acme Inc", "https://acme.com"), row(3, "ACME", "https://www.acme.com/"),
                 row(4, "Acme", "https://acme.co.uk"), row(5, "Bolt", "https://bolt.com", "https://jobs.lever.co/bolt"),
                 row(6, "Bolt Technologies", "https://bolttech.io", "https://jobs.lever.co/bolt")])
        self.assertEqual([c["source_row"] for c in r["companies"]], [2, 4, 5])
        self.assertEqual(r["duplicates"], [{"source_row": 3, "duplicate_of_row": 2, "key": "domain:acme.com"},
                                           {"source_row": 6, "duplicate_of_row": 5, "key": "board:lever:bolt"}])
        self.assertEqual(by_row(r, 5)["company_name"], "Bolt")  # the kept row's name, never a merged alias
        self.assertEqual(run(list(reversed(SUPPORTED)))["companies"], run(SUPPORTED)["companies"])


class PlanCheckpointWaveTests(unittest.TestCase):
    def test_plan_has_stable_batches_politeness_and_retry_metadata(self):
        rows = [row(n, f"Co{n}", known=f"https://boards.greenhouse.io/co{n}") for n in range(2, 7)]
        p1, p2 = run(rows, batch_size=2)["plan"], run(list(reversed(rows)), batch_size=2)["plan"]
        self.assertEqual(p1, p2)
        self.assertEqual([len(b["entries"]) for b in p1["batches"]], [2, 2, 1])
        self.assertRegex(p1["batches"][0]["batch_id"], r"^vb-0001-[0-9a-f]{10}$")
        e = p1["batches"][0]["entries"][0]
        self.assertEqual((e["request_host"], e["politeness_key"]), ("boards-api.greenhouse.io", "boards-api.greenhouse.io"))
        self.assertEqual(p1["politeness"]["max_in_flight_per_host"], 1)
        self.assertEqual(p1["retry_policy"], vbp.RETRY_POLICY)
        self.assertEqual(p1["requests_made"], 0)

    def test_resume_starts_at_next_company_without_repeating_verified(self):
        rows = SUPPORTED
        evidence = [ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/acme"), ev(3, "lever", "bolt", "https://jobs.lever.co/bolt"),
                    ev(5, "smartrecruiters", "DeltaCorp", "https://jobs.smartrecruiters.com/DeltaCorp")]
        full = run(rows, evidence)
        first = run(rows, evidence, limit=2)
        self.assertEqual([x["source_row"] for x in first["verification"]["records"]], [2, 3])
        self.assertEqual(first["verification"]["checkpoint"]["next_index"], 2)
        second = run(rows, evidence, checkpoint=first["verification"]["checkpoint"])
        self.assertEqual([x["source_row"] for x in second["verification"]["records"]], [4, 5, 6])
        combined = first["verification"]["records"] + second["verification"]["records"]
        self.assertEqual(combined, full["verification"]["records"])
        self.assertEqual(second["verification"]["checkpoint"]["verified_board_keys"], ["greenhouse:acme", "lever:bolt", "smartrecruiters:deltacorp"])
        # Resuming a finished run does nothing; a checkpoint for other input is refused.
        self.assertEqual(run(rows, evidence, checkpoint=second["verification"]["checkpoint"])["verification"]["records"], [])
        with self.assertRaises(vbp.PipelineError):
            run(rows[:2], evidence, checkpoint=first["verification"]["checkpoint"])

    def test_waves_are_deterministic_capped_and_keep_provenance(self):
        n = 1450
        rows = [row(i, f"Co{i}", known=f"https://boards.greenhouse.io/co{i}") for i in range(2, n + 2)]
        evidence = [ev(i, "greenhouse", f"co{i}", f"https://boards.greenhouse.io/co{i}") for i in range(2, n + 2)]
        w = run(rows, evidence)["waves"]
        self.assertEqual([x["count"] for x in w], [200, 1000, 250])
        self.assertEqual([x["cap"] for x in w], [200, 1000, 1000])
        self.assertEqual(w[0]["records"][0]["source_row"], 2)
        self.assertEqual(w[1]["records"][0]["source_row"], 202)
        self.assertEqual(run(list(reversed(rows)), evidence)["waves"], w)
        self.assertTrue(all(x["note"].startswith("Proposal only") for x in w))

    def test_unicode_names_and_international_urls_are_preserved(self):
        r = run([row(2, "Société Générale ✓", "https://bücher.example/karriere"), row(3, "株式会社テスト", "https://テスト.jp")])
        a, b = by_row(r, 2), by_row(r, 3)
        self.assertEqual((a["company_name"], a["website_url"], a["normalized_domain"]), ("Société Générale ✓", "https://bücher.example/karriere", "xn--bcher-kva.example"))
        self.assertEqual(b["company_name"], "株式会社テスト")
        self.assertEqual(b["normalized_domain"], "xn--zckzah.jp")
        self.assertEqual([g["pattern"] for g in r["custom_report"]], ["<domain>/", "<domain>/karriere"])


class SafetyTests(unittest.TestCase):
    def test_cli_writes_only_to_out_dir_never_registry_or_workflows(self):
        before = hashlib.sha256(REGISTRY.read_bytes()).hexdigest() if REGISTRY.exists() else None
        with tempfile.TemporaryDirectory() as tmp:
            code = vbp.main(["--csv", str(FIXTURES / "companies.csv"), "--company-col", "Company", "--website-col", "Website",
                             "--known-ats-col", "Known ATS URL", "--source-version", V, "--evidence", str(FIXTURES / "evidence.json"),
                             "--checked-at", CHECKED_AT, "--out-dir", tmp])
            self.assertEqual(code, 0)
            written = sorted(p.name for p in Path(tmp).iterdir())
        self.assertEqual(written, ["checkpoint.json", "custom_pattern_report.json", "pipeline_report.json", "verification_plan.json", "wave_001.json"])
        self.assertEqual(hashlib.sha256(REGISTRY.read_bytes()).hexdigest() if REGISTRY.exists() else None, before)
        for bad in (REPO / "data", REPO / ".github" / "workflows", REPO / "data" / "sub"):
            with self.subTest(bad=bad), self.assertRaises(vbp.PipelineError):
                vbp.write_outputs(run(SUPPORTED), bad)

    def test_negative_control_names_domains_logos_and_search_never_verify(self):
        rows = [row(2, "Greenhouse Lever Ashby Ltd", "https://greenhouse-lever.example"), row(3, "Mike", "https://mike.com", "https://www.google.com/search?q=mike+greenhouse")]
        evidence = [ev(2, "greenhouse", "greenhouseleverashby", "https://boards.greenhouse.io/greenhouseleverashby"),  # guessed from the name
                    ev(3, "greenhouse", "mike", "https://boards.greenhouse.io/mike", logo_url="https://boards.greenhouse.io/mike/logo.png"),  # domain guess
                    ev(None, "lever", "mike", "https://jobs.lever.co/mike")]  # unbound guess
        r = run(rows, evidence)
        self.assertEqual([by_row(r, n)["bucket"] for n in (2, 3)], ["custom_or_unknown", "custom_or_unknown"])
        self.assertEqual(r["verification"]["records"], [])
        self.assertEqual(r["waves"], [])
        self.assertEqual(sorted(u["reason"] for u in r["verification"]["unmatched_evidence"]),
                         ["no_supported_candidate_for_row", "no_supported_candidate_for_row", "not_bound_to_a_candidate"])
        injected = {**r, "waves": [{"records": [{"board_id": "greenhouse:mike"}]}]}
        with self.assertRaises(AssertionError):
            self.assertEqual(injected["waves"], [])

    def test_wrong_board_url_is_a_mismatch_not_verified(self):
        x = rec(run([SUPPORTED[0]], [ev(2, "greenhouse", "acme", "https://boards.greenhouse.io/other")]), 2)
        self.assertEqual((x["status"], x["reason"]), ("unverified", "board_url_mismatch"))


if __name__ == "__main__":
    unittest.main()
