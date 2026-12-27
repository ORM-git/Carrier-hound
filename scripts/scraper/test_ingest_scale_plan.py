"""Offline tests for ingest_scale_plan. Proposals come from #933's own verified_board_pipeline functions, so the
planner is tested against the exact fields #933 emits. No network, no registry write, no alert send."""

from __future__ import annotations

import copy
import hashlib
import tempfile
import unittest
from pathlib import Path

from scripts.scraper import ingest_scale_plan as isp
from scripts.scraper import verified_board_pipeline as vbp

REPO = Path(__file__).resolve().parent.parent.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "ingest_scale_plan"
NOW = "2026-11-30T12:00:00+00:00"


def waves(n: int, provider: str = "greenhouse") -> list[dict]:
    hosts = {"greenhouse": "https://boards.greenhouse.io/{t}", "lever": "https://jobs.lever.co/{t}"}
    rows = [{"source_row": i, "company_name": f"Co{i}", "website_url": "", "known_ats_url": hosts[provider].format(t=f"co{i}"),
             "source_version": "sheet-v1"} for i in range(2, n + 2)]
    ev = [{"source_row": i, "provider": provider, "token": f"co{i}", "board_url": hosts[provider].format(t=f"co{i}"),
           "http_status": 200, "sample_job_count": 5, "evidence_kind": "fixture"} for i in range(2, n + 2)]
    return vbp.run_pipeline(rows, ev, checked_at="2026-11-30T00:00:00Z")["waves"]


def event(board, status=200, complete=True, seen=10, valid=10, mapping="greenhouse-map-v3", **kw):
    e = {"board_key": board, "source": board, "fetch_started_at": "2026-11-30T11:00:00+00:00", "page_status": status,
         "complete_board": complete, "rows_seen": seen, "rows_valid": valid, "schema_mapping_version": mapping}
    e.update(kw)
    return {k: v for k, v in e.items() if v is not None}


def plan(w, **kw):
    policy = {"reference_time": NOW, "shard_size": kw.pop("shard_size", 50), **kw.pop("policy", {})}
    return isp.plan_ingest(w, registry=kw.pop("registry", []), health=kw.pop("health", {}), fetch_events=kw.pop("fetch_events", []),
                           arrivals=kw.pop("arrivals", []), provider_policy=kw.pop("provider_policy", {}), policy=policy)


def outcome(r, key):
    return next(o for o in r["board_outcomes"] if o["board_key"] == key)


class ShardPlanTests(unittest.TestCase):
    def test_first_wave_of_200_gives_deterministic_stable_shards(self):
        w = waves(200)
        self.assertEqual([x["count"] for x in w], [200])
        a, b = plan(w), plan(copy.deepcopy(w)[::-1])
        self.assertEqual(a["shards"], b["shards"])
        self.assertEqual([s["size"] for s in a["shards"]], [50, 50, 50, 50])
        self.assertRegex(a["shards"][0]["shard_id"], r"^greenhouse-001-[0-9a-f]{10}$")
        self.assertEqual([e["order"] for e in a["entries"]], list(range(200)))
        e = a["entries"][0]
        self.assertEqual(set(e), {"board_key", "board_id", "provider", "token", "shard_id", "order", "reason", "health_state",
                                  "conditional_get", "cadence", "provenance"})
        self.assertEqual((e["reason"], e["health_state"], e["cadence"]), ("verified_proposal", "never_seen", "unchanged"))

    def test_later_wave_of_1000_is_deterministic_and_resumable(self):
        w = waves(1200)
        self.assertEqual([x["count"] for x in w], [200, 1000])
        later = [w[1]]
        full = plan(later, shard_size=100)
        self.assertEqual(len(full["shards"]), 10)
        done = [s["shard_id"] for s in full["shards"][:3]]
        resumed = plan(later, shard_size=100, policy={"completed_shards": done})
        self.assertEqual(resumed["shards"], full["shards"])  # ids never shift on resume
        self.assertEqual(resumed["remaining_shards"], [s["shard_id"] for s in full["shards"][3:]])
        with self.assertRaises(isp.PlanError):
            plan(later, shard_size=100, policy={"completed_shards": ["greenhouse-999-deadbeef00"]})

    def test_missing_or_unverified_proposal_evidence_is_unplanned_unknown(self):
        w = waves(4)
        recs = w[0]["records"]
        recs[0] = {**recs[0], "status": "unverified"}
        recs[1] = {k: v for k, v in recs[1].items() if k != "evidence_hash"}
        recs[2] = {**recs[2], "contract_version": "something-else"}
        r = plan(w, registry=[{"ats": "greenhouse", "token": "co5"}])
        self.assertEqual(r["entries"], [])
        self.assertEqual([(u["board_key"], u["state"], u["reason"]) for u in r["unplanned"]], [
            ("greenhouse:co2", "unknown", "not_verified"), ("greenhouse:co3", "unknown", "missing_evidence_hash"),
            ("greenhouse:co4", "unknown", "contract_version_mismatch"), ("greenhouse:co5", "already_registered", "already_in_registry")])
        self.assertEqual(plan([])["entries"], [])

    def test_preserves_source_identity_evidence_hash_shard_policy_and_versions(self):
        w = waves(2)
        r = plan(w, shard_size=7, policy={"stale_after_hours": 48})
        p = r["entries"][0]["provenance"]
        src = w[0]["records"][0]
        self.assertEqual(p, {"source_row": 2, "source_version": "sheet-v1", "company_name": "Co2", "evidence_hash": src["evidence_hash"],
                             "proposal_contract_version": vbp.CONTRACT_VERSION, "wave": 1, "checked_at": "2026-11-30T00:00:00Z"})
        self.assertEqual((r["contract_version"], r["policy"]["shard_size"], r["policy"]["stale_after_hours"]), ("ingest-scale-plan-v1", 7, 48))
        self.assertEqual(r["policy"]["retry"], vbp.RETRY_POLICY)
        self.assertEqual((r["requests_made"], r["alerts_sent"], r["enabled"]), (0, False, False))

    def test_conditional_get_only_where_provider_evidence_supports_it(self):
        w = waves(1) + [{**waves(1, "lever")[0], "wave": 2}]
        r = plan(w, provider_policy={"greenhouse": {"conditional_get": True, "evidence": "fetch_greenhouse captures ETag (fetchers.py)"},
                                     "lever": {"conditional_get": False}})
        by = {e["provider"]: e["conditional_get"] for e in r["entries"]}
        self.assertEqual(by["greenhouse"], {"enabled": True, "evidence": "fetch_greenhouse captures ETag (fetchers.py)"})
        self.assertEqual(by["lever"], {"enabled": False, "reason": "provider_policy_not_supported"})
        self.assertEqual(plan(waves(1))["entries"][0]["conditional_get"], {"enabled": False, "reason": "no_provider_evidence"})
        # A provider the fetchers cannot do conditionally stays off even if the fixture claims support.
        self.assertEqual(isp.conditional_get("smartrecruiters", {"smartrecruiters": {"conditional_get": True, "evidence": "x"}}),
                         {"enabled": False, "reason": "fetcher_has_no_conditional_get"})


class HealthTests(unittest.TestCase):
    def test_one_board_failure_does_not_stop_unrelated_boards(self):
        keys = [f"greenhouse:co{i}" for i in range(2, 8)]
        events = [event(keys[0], status=404, complete=None, seen=None, valid=None, mapping=None),
                  event(keys[1], status=429, complete=None, seen=None, valid=None, mapping=None),
                  event(keys[2], status="timeout", complete=None, seen=None, valid=None, mapping=None),
                  event(keys[3], status="malformed", complete=None, seen=None, valid=None, mapping=None),
                  event(keys[4]), event(keys[5])]
        r = plan(waves(6), fetch_events=events)
        self.assertEqual([outcome(r, k)["outcome"] for k in keys],
                         ["not_found_warning", "rate_limited", "timeout", "malformed_payload", "complete", "complete"])
        self.assertEqual([outcome(r, k)["cleanup_authorized"] for k in keys], [False, False, False, False, True, True])
        self.assertEqual(outcome(r, keys[1])["retry"], {"retry": True, "cooldown_seconds": vbp.RETRY_POLICY["cooldown_seconds_after_429"]})
        self.assertEqual(len(r["entries"]), 6)  # every board is still planned

    def test_partial_board_is_incomplete_and_never_authorizes_cleanup(self):
        r = plan(waves(1), fetch_events=[event("greenhouse:co2", complete=False, seen=40, valid=40)])
        o = outcome(r, "greenhouse:co2")
        self.assertEqual((o["outcome"], o["state"], o["cleanup_authorized"], o["cleanup_reason"]),
                         ("incomplete", "incomplete", False, "partial_board"))
        # A partial-coverage provider never authorizes cleanup, even with a complete-looking event.
        sr = isp.board_outcome("smartrecruiters:acme", "smartrecruiters", [event("smartrecruiters:acme", mapping="sr-map-v1")])
        self.assertEqual((sr["outcome"], sr["cleanup_authorized"], sr["cleanup_reason"]), ("complete", False, "partial_coverage_provider"))

    def test_schema_mapping_version_is_required_on_complete_board_evidence(self):
        o = outcome(plan(waves(1), fetch_events=[event("greenhouse:co2", mapping=None)]), "greenhouse:co2")
        self.assertEqual((o["outcome"], o["cleanup_authorized"], o["cleanup_reason"]), ("incomplete", False, "missing_schema_mapping_version"))

    def test_slug_404_is_a_warning_and_other_boards_keep_cleanup(self):
        events = [event("greenhouse:thoughtworks", status=404, complete=None, seen=None, valid=None, mapping=None), event("greenhouse:co2")]
        r = plan(waves(1), fetch_events=events)
        tw = outcome(r, "greenhouse:thoughtworks")
        self.assertEqual((tw["outcome"], tw["state"], tw["cleanup_authorized"]), ("not_found_warning", "warning", False))
        self.assertTrue(outcome(r, "greenhouse:co2")["cleanup_authorized"])
        self.assertEqual([(a["kind"], a["severity"]) for a in r["alerts"] if a["subject"] == "greenhouse:thoughtworks"], [("board_not_found", "warning")])

    def test_fetch_events_and_job_arrivals_stay_separate_metrics(self):
        r = plan(waves(2), fetch_events=[event("greenhouse:co2", seen=30, valid=28)],
                 arrivals=[{"board_key": "greenhouse:co3", "new_jobs": 12, "reposts": 1, "duplicates": 0}])
        self.assertEqual(r["fetch_metrics"], {"boards_with_events": 1, "boards_complete": 1, "rows_seen": 30, "rows_valid": 28})
        self.assertEqual(r["arrival_metrics"], {"boards_with_arrivals": 1, "new_jobs": 12, "reposts": 1, "duplicates": 0})
        self.assertEqual(outcome(r, "greenhouse:co3")["outcome"], "no_fetch_evidence")  # arrivals are not fetch evidence

    def test_alert_inputs_are_separate_and_never_sent(self):
        arrivals = [{"board_key": "greenhouse:co2", "new_jobs": 2, "reposts": 3, "duplicates": 3, "latest_posted_at": "2026-11-25T12:00:00+00:00",
                     "countries": ["IN"], "occupations": ["software"]}]
        health = {"greenhouse:co3": {"state": "completed", "last_success_at": "2026-11-20T00:00:00+00:00"}}
        events = [event("greenhouse:co3", status="timeout", complete=None, seen=None, valid=None, mapping=None)]
        r = plan(waves(2), arrivals=arrivals, health=health, fetch_events=events,
                 policy={"duplicate_rate_threshold": 0.5, "freshness_lag_hours": 48, "stale_after_hours": 72,
                         "expected_countries": ["IN", "US"], "expected_occupations": ["software", "data"]})
        kinds = sorted((a["kind"], a["subject"]) for a in r["alerts"])
        self.assertEqual(kinds, [("coverage_gap_country", "all_boards"), ("coverage_gap_occupation", "all_boards"),
                                 ("duplicate_repost_rate", "greenhouse:co2"), ("freshness_lag", "greenhouse:co2"),
                                 ("source_down", "greenhouse:co3"), ("stale", "greenhouse:co3")])
        a = {x["kind"]: x for x in r["alerts"]}
        self.assertEqual((a["duplicate_repost_rate"]["value"], a["freshness_lag"]["value"]), (0.75, 120.0))
        self.assertEqual((a["coverage_gap_country"]["value"], a["coverage_gap_occupation"]["value"]), (["US"], ["data"]))
        self.assertTrue(all(x["sent"] is False for x in r["alerts"]))
        self.assertEqual(r["entries"][1]["health_state"], "completed")

    def test_negative_control_job_count_alone_never_proves_complete_health(self):
        r = plan(waves(1), arrivals=[{"board_key": "greenhouse:co2", "new_jobs": 500, "reposts": 0, "duplicates": 0}])
        o = outcome(r, "greenhouse:co2")
        self.assertEqual((o["outcome"], o["cleanup_authorized"]), ("no_fetch_evidence", False))
        # The proposal's sample_job_count is not fetch evidence either.
        self.assertEqual(r["entries"][0]["health_state"], "never_seen")
        forged = {**o, "outcome": "complete"}
        with self.assertRaises(AssertionError):
            self.assertEqual(forged["outcome"], "no_fetch_evidence")


class SafetyTests(unittest.TestCase):
    def test_cli_writes_only_to_out_dir(self):
        registry = REPO / "data" / "ats-company-registry.json"
        before = hashlib.sha256(registry.read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            code = isp.main(["--waves", str(FIXTURES / "wave_001.json"), "--registry", str(FIXTURES / "registry.json"),
                             "--health", str(FIXTURES / "health.json"), "--fetch-events", str(FIXTURES / "fetch_events.json"),
                             "--arrivals", str(FIXTURES / "arrivals.json"), "--provider-policy", str(FIXTURES / "provider_policy.json"),
                             "--reference-time", NOW, "--shard-size", "50", "--out-dir", tmp])
            self.assertEqual(code, 0)
            self.assertEqual(sorted(p.name for p in Path(tmp).iterdir()), ["ingest_scale_plan.json"])
        self.assertEqual(hashlib.sha256(registry.read_bytes()).hexdigest(), before)
        with self.assertRaises(isp.PlanError):
            isp.write_plan(plan([]), REPO / ".github" / "workflows")


if __name__ == "__main__":
    unittest.main()
