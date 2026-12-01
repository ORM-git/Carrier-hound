"""Offline tests for alert_metric_calculators. Seen exports are #970's own emit() output; jobs and expectations are
SYNTHETIC fixtures with hand-computed expected values. #947's router is run on the metric records to prove the shape.
No network, no DB, nothing sent."""

from __future__ import annotations

import ast
import copy
import json
from pathlib import Path

import pytest

from scripts.scraper import alert_metric_calculators as amc
from scripts.scraper import alert_routing_dry_run as ard
from scripts.scraper import offline_fetch_evidence as ofe

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "alert_metrics"
FE = HERE / "fixtures" / "fetch_evidence"
AR = HERE.parent / "fixtures" / "alert_routing_dry_run"
NOW = "2026-12-01T06:00:00Z"
PLAN = {"r1": ([FE / "gh_complete.json", FE / "sr_complete_multipage.json"], "2026-12-01T00:00:00Z", "2026-12-01T00:01:00Z"),
        "r2": ([F / "inputs" / "gh_complete_4jobs.json", FE / "sr_complete_multipage.json", FE / "ashby_ok.json"],
               "2026-12-01T04:00:00Z", "2026-12-01T04:01:00Z")}


def emit_runs(root: Path) -> list[Path]:
    for name, (fixtures, start, end) in PLAN.items():
        ofe.emit(fixtures, root / name, start, end)
    return [root / n / "seen_events.jsonl" for n in PLAN]


def read(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))


def seen_rows():
    return [json.loads(line) for n in PLAN for line in (F / "runs" / n / "seen_events.jsonl").read_text(encoding="utf-8").splitlines() if line]


@pytest.fixture()
def bundle():
    return amc.calculate(seen_rows(), read(F / "jobs.json")["jobs"], read(F / "expectations.json"), NOW)


def metric(b, source, kind, reason_part=""):
    return next(m for m in b["metrics"] if m["source_identity"]["board_key"] == source and m["kind"] == kind and reason_part in m["reason"])


def test_committed_seen_exports_match_970_emit(tmp_path):
    emit_runs(tmp_path)
    for n in PLAN:
        assert (F / "runs" / n / "seen_events.jsonl").read_text(encoding="utf-8") == (tmp_path / n / "seen_events.jsonl").read_text(encoding="utf-8")


def test_1_duplicate_and_repost_rates_hand_computed(bundle):
    gh = bundle["perSource"]["greenhouse:acme"]["duplicateRepost"]
    # latest fetch 04:01 sees acme-11..14; 11/12 first seen 00:01 -> duplicates; 13 explicit repost; 12 null + 14 absent -> unknown
    assert gh == {"fetchAt": "2026-12-01T04:01:00Z", "seenKeys": 4, "duplicates": 2, "duplicateUnknown": 0,
                  "explicitReposts": 1, "repostUnknown": 2, "duplicateRate": 0.5, "repostRate": 0.25, "duplicateOrRepostRate": 0.75}
    sr = bundle["perSource"]["smartrecruiters:acme"]["duplicateRepost"]
    # a3 has two rows with no first_seen_at -> duplicate unknown; its repost flags [false, null] -> unknown, not a repost
    assert (sr["seenKeys"], sr["duplicates"], sr["duplicateUnknown"], sr["explicitReposts"], sr["repostUnknown"]) == (3, 2, 1, 0, 1)
    assert sr["duplicateOrRepostRate"] == 0.6667
    ash = bundle["perSource"]["ashby:acme"]["duplicateRepost"]
    assert (ash["duplicates"], ash["explicitReposts"], ash["repostUnknown"]) == (0, 0, 1)  # no job row: new key, repost unknown
    assert metric(bundle, "greenhouse:acme", "duplicate_repost_rate")["value"] == 0.75


def test_1b_no_explicit_evidence_is_never_a_repost(bundle):
    jobs = copy.deepcopy(read(F / "jobs.json")["jobs"])
    for j in jobs:
        j.pop("repost", None)
    b = amc.calculate(seen_rows(), jobs, read(F / "expectations.json"), NOW)
    for s in b["perSource"].values():
        if "duplicateRepost" in s:
            d = s["duplicateRepost"]
            assert d["explicitReposts"] == 0 and d["repostUnknown"] == d["seenKeys"]
    for j in jobs:
        j["repost"] = "yes"  # not the literal true
    b = amc.calculate(seen_rows(), jobs, read(F / "expectations.json"), NOW)
    assert b["perSource"]["greenhouse:acme"]["duplicateRepost"]["explicitReposts"] == 0


def test_neighbour_board_never_leaks(bundle):
    # greenhouse:acme-labs carries acme-13 with repost true and an old first_seen_at; acme stays as computed above
    assert bundle["perSource"]["greenhouse:acme"]["duplicateRepost"]["duplicates"] == 2
    assert bundle["perSource"]["greenhouse:acme-labs"]["coverage"]["countries"]["unmeasured"] == {"DE": 1}


def test_2_lag_quantiles_hand_computed_and_unknowns_do_not_shift(bundle):
    gh = bundle["perSource"]["greenhouse:acme"]["freshness"]
    # lags at first seen: acme-11 3h, acme-12 12h, acme-13 1h; acme-14 has no posted_at
    assert gh == {"measured": 3, "unknownLag": 1, "invalidLag": 0, "lagHours": {"p50": 3.0, "p90": 12.0, "p99": 12.0}, "method": "nearest-rank"}
    sr = bundle["perSource"]["smartrecruiters:acme"]["freshness"]
    # a1 48h, a3 24h; a2 was posted after it was seen -> invalid, not zero
    assert (sr["measured"], sr["unknownLag"], sr["invalidLag"], sr["lagHours"]) == (2, 0, 1, {"p50": 24.0, "p90": 48.0, "p99": 48.0})
    assert bundle["perSource"]["ashby:acme"]["freshness"]["lagHours"] == {"p50": None, "p90": None, "p99": None}
    jobs = copy.deepcopy(read(F / "jobs.json")["jobs"])
    for j in jobs:
        if j["source_job_id"] == "acme-11":
            j["posted_at"] = None
    b = amc.calculate(seen_rows(), jobs, read(F / "expectations.json"), NOW)["perSource"]["greenhouse:acme"]["freshness"]
    assert b["unknownLag"] == 2 and b["measured"] == 2 and b["lagHours"] == {"p50": 1.0, "p90": 12.0, "p99": 12.0}  # dropped, never 0


def test_nearest_rank_on_ten_values():
    v = [float(x) for x in range(1, 11)]
    assert [amc.nearest_rank(v, p) for p in (50, 90, 99)] == [5.0, 9.0, 10.0]


def test_seen_after_clock_is_invalid_not_measured():
    b = amc.calculate(seen_rows(), read(F / "jobs.json")["jobs"], read(F / "expectations.json"), "2026-12-01T02:00:00Z")
    gh = b["perSource"]["greenhouse:acme"]["freshness"]
    assert gh["invalidLag"] == 1 and gh["measured"] == 2  # acme-13 first seen 04:01 is after the 02:00 clock


def test_3_coverage_counts_and_unmeasured_gaps(bundle):
    gh = bundle["perSource"]["greenhouse:acme"]["coverage"]
    assert gh["countries"] == {"measured": {"DE": 0, "IN": 1, "US": 2}, "unmeasured": {}, "unknown": 1}
    assert gh["occupations"] == {"measured": {"engineering": 2}, "unmeasured": {"design": 1, "sales": 1}, "unknown": 0}
    sr = bundle["perSource"]["smartrecruiters:acme"]["coverage"]
    assert sr["countries"] == {"measured": {"US": 3}, "unmeasured": {"GB": 1}, "unknown": 0}
    assert sr["occupations"] == {"measured": {}, "unmeasured": {"engineering": 4}, "unknown": 0}  # no expectation entry
    assert bundle["perSource"]["lever:acme"]["coverage"]["countries"]["measured"] == {"US": 0}  # expected, measured zero
    ash = bundle["perSource"]["ashby:acme"]["coverage"]
    assert ash["countries"]["measured"] == {} and ash["occupations"]["measured"] == {}  # not in the matrix: unmeasured
    kinds = {(m["source_identity"]["board_key"], m["kind"]) for m in bundle["metrics"]}
    assert ("ashby:acme", "coverage_gap_country") not in kinds and ("smartrecruiters:acme", "coverage_gap_occupation") not in kinds


def test_4_every_metric_echoes_threshold_and_has_no_firing_decision(bundle):
    assert bundle["metrics"]
    for m in bundle["metrics"]:
        assert m["threshold"] == amc.THRESHOLDS[m["kind"]]
        assert m["severity"] is None and m["would_notify"] is None and m["sent"] is False
    assert all(t["status"] == "PROPOSAL" for t in bundle["thresholds"].values())
    text = json.dumps(bundle)
    for word in ("exceed", "breach", "fire\"", "\"fired\": true", "\"sent\": true"):
        assert word not in text


def test_5_records_match_947_input_shape_and_route_to_blocked(bundle):
    ref = read(AR / "rollout_alerts.json")
    ref_keys = {tuple(sorted(a)) for a in ref["alerts"]}
    assert {tuple(sorted(m)) for m in bundle["metrics"]} <= ref_keys
    for m in bundle["metrics"]:
        assert sorted(m["source_identity"]) == sorted(ard.IDENTITY_FIELDS)
    wrapped = {"status": "DRY_RUN_ONLY", "contract_version": ard.SIMULATION_CONTRACT, "sent": False, "alerts": bundle["metrics"]}
    out = ard.route(read(AR / "rollout_simulation.json"), wrapped, read(AR / "source_health.json"), read(AR / "policy.json"), NOW)
    recs = [r for r in out["routing"]["records"] if r["kind"] in amc.THRESHOLDS]
    assert len(recs) == len(bundle["metrics"])
    assert all(r["class"] == "blocked" for r in recs)  # no severity decided here, so routing refuses to notify
    assert out["payloads"]["drafts"] == [] and out["routing"]["summary"]["alerts_sent"] is False


def test_6_not_imported_by_any_run_path_and_no_apply_path():
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "alert_metric_calculators.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("alert_metric_calculators" in n for n in names), py.name
    src = (HERE / "alert_metric_calculators.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "hashlib", "json", "math", "sys", "collections", "pathlib", "typing", "scripts"}
    assert "alert_routing_dry_run" not in src and "fetch_evidence import" not in src  # no routing, never #962
    for word in ("--apply", "def apply", "requests", "httpx", "urllib", "smtplib", "webhook", "supabase", "psycopg"):
        assert word not in src


def test_7_deterministic(tmp_path):
    seen = emit_runs(tmp_path / "runs")
    for o in ("o1", "o2"):
        amc.run(list(reversed(seen)) if o == "o2" else seen, F / "jobs.json", F / "expectations.json", NOW, tmp_path / o)
    for f in ("alert_metrics_bundle.json", "alert_metrics_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["alert_metrics_bundle.json", "alert_metrics_summary.md"]


def test_8_negative_control(bundle):
    assert bundle["status"] == "DRY_RUN_ONLY" and bundle["contractVersion"] == "alert-metrics-dry-run-v1"
    for flag in ("liveAlert", "liveBaseline", "fired", "routed", "sent", "deliveryProof", "approvalEvidence", "productionEvidence"):
        assert bundle[flag] is False
    assert bundle["evidenceBasis"].startswith("fixture-derived")
    assert "Nothing fired, routed or sent" in amc.summarize(bundle)


def test_rejects_bad_expectations():
    with pytest.raises(ValueError):
        amc.calculate(seen_rows(), [], {"sources": {}}, NOW)


def test_cli(tmp_path, capsys):
    args = ["--jobs", str(F / "jobs.json"), "--expectations", str(F / "expectations.json"), "--now", NOW, "--out-dir", str(tmp_path)]
    for n in PLAN:
        args += ["--seen", str(F / "runs" / n / "seen_events.jsonl")]
    assert amc.main(args) == 0
    assert "DRY_RUN_ONLY" in capsys.readouterr().out
