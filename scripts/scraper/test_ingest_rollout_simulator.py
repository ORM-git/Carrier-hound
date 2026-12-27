"""Offline tests for ingest_rollout_simulator. Sockets blocked; nothing written outside tmp."""

import copy
import hashlib
import json
import socket
from pathlib import Path

import pytest

from scripts.scraper import ingest_rollout_simulator as sim

FIX = Path(__file__).resolve().parent.parent / "fixtures" / "ingest_rollout_simulator"
CLOCK = "2026-12-02T12:00:00Z"


def _blocked(*a, **k):
    raise AssertionError("network access attempted")


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    for name in ("connect", "connect_ex", "sendto", "sendall"):
        monkeypatch.setattr(socket.socket, name, _blocked)
    monkeypatch.setattr(socket, "create_connection", _blocked)
    monkeypatch.setattr(socket, "getaddrinfo", _blocked)


def _load(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def _fixture(**over):
    args = dict(plan=_load("registry_plan.json"), shard_plan=_load("shard_plan.json"), events=_load("fetch_events.json"),
                policy=_load("policy.json"), clock=CLOCK, arrivals=_load("arrivals.json"),
                approval=_load("approval.mismatched.json"))
    args.update(over)
    return sim.simulate(**args)


def _b(r, key):
    return next(b for b in r["boards"] if b["board_key"] == key)


def _approved(r, plan=None):
    """A matching approval and an applyable registry plan: used only to show what the gates would be."""
    return {"contract_version": sim.APPROVAL_CONTRACT, "scope": "live_canary_rollout", "rollout_fingerprint": r["rollout_fingerprint"],
            "approved_by": "owner", "approval_ref": "issue-1", "approved_at": "2026-12-01T00:00:00Z", "expires_at": "2026-12-31T00:00:00Z"}


def _big(n_first=200, n_later=0, shard_size=50):
    """Synthetic plan/shards/events: every board passes."""
    h = lambda s: hashlib.sha256(s.encode()).hexdigest()
    keys1 = [f"greenhouse:co{i:04d}" for i in range(n_first)]
    keys2 = [f"lever:co{i:04d}" for i in range(n_later)]
    cands = [{"kind": "verified_board_proposal", "key": k, "action": "add",
              "normalized": {"provider": k.split(":")[0], "token": k.split(":")[1], "source_row": i + 1, "evidence_hash": h(k)}}
             for i, k in enumerate(keys1 + keys2)]
    waves = [{"wave_id": "rdw-001-big", "cap": 200, "count": len(keys1), "keys": keys1}]
    if keys2:
        waves.append({"wave_id": "rdw-002-big", "cap": 1000, "count": len(keys2), "keys": keys2})
    shards = []
    for prov, keys in (("greenhouse", keys1), ("lever", keys2)):
        for j in range(0, len(keys), shard_size):
            chunk = keys[j:j + shard_size]
            shards.append({"shard_id": f"{prov}-{j // shard_size + 1:03d}-{h(''.join(chunk))[:10]}", "provider": prov,
                           "size": len(chunk), "board_keys": chunk})
    plan = {"status": "DRY_RUN_ONLY", "contract_version": "registry-dry-run-v1", "plan_fingerprint": h("big"),
            "applyable": True, "waves": waves, "candidates": cands}
    shard_plan = {"contract_version": "ingest-scale-plan-v1", "alerts_sent": False, "enabled": False, "shards": shards}
    events = [{"board_key": k, "source": k, "fetch_started_at": "2026-12-02T10:00:00Z", "page_status": 200, "complete_board": True,
               "rows_seen": 5, "rows_valid": 5, "schema_mapping_version": "map-v1"} for k in keys1 + keys2]
    policy = {**_load("policy.json"), "expected_countries": [], "expected_occupations": []}
    return plan, shard_plan, events, policy


def test_fixture_summary():
    r = _fixture()
    assert r["status"] == "DRY_RUN_ONLY" and r["complete"]
    assert r["summary"]["counts"] == {"pass": 1, "warning": 6, "failed": 1, "blocked": 1, "skipped": 1, "conflicting": 1}
    assert r["wave_gate"] == "blocked" and r["wave_gate_if_approved"] == "pause"
    assert r["summary"]["alerts_sent"] is False and r["summary"]["cleanup_performed"] is False
    assert r["summary"]["live_readiness_claim"] is False


def test_1_first_wave_200_deterministic_shard_order():
    plan, sp, ev, pol = _big(200)
    sp["shards"] = list(reversed(sp["shards"]))  # input order must not matter
    a = sim.simulate(plan, sp, ev, pol, CLOCK)
    b = sim.simulate(plan, copy.deepcopy(sp), list(reversed(ev)), pol, CLOCK)
    assert a["boards"] == b["boards"] and a["wave"]["cap"] == 200 and a["wave"]["count"] == 200
    ids = [x["shard_id"] for x in a["boards"]]
    assert ids == sorted(ids) and [x["order"] for x in a["boards"]] == list(range(200))
    first = a["boards"][0]
    assert {k: first[k] for k in ("board_key", "provider", "token", "source_row", "registry_action")} == \
        {"board_key": "greenhouse:co0000", "provider": "greenhouse", "token": "co0000", "source_row": 1, "registry_action": "add"}
    assert len(first["evidence_hash"]) == 64 and a["summary"]["counts"]["pass"] == 200
    assert a["wave_gate"] == "blocked"  # no approval even though every event passes
    ok = sim.simulate(plan, sp, ev, pol, CLOCK, approval=_approved(a))
    assert ok["wave_gate"] == "continue" and all(s["gate"] == "continue" for s in ok["shards"])


def test_2_later_wave_1000_deterministic_and_resumable():
    plan, sp, ev, pol = _big(200, 1000)
    full = sim.simulate(plan, sp, ev, pol, CLOCK, wave_id="rdw-002-big")
    assert full["wave"] == {"wave_id": "rdw-002-big", "number": 2, "cap": 1000, "count": 1000}
    assert sum(b["outcome"] == "pass" for b in full["boards"]) == 1000
    part = sim.simulate(plan, sp, ev, pol, CLOCK, wave_id="rdw-002-big", max_boards=450)
    assert not part["complete"] and part["wave_gate"] is None
    rest = sim.simulate(plan, sp, ev, pol, CLOCK, wave_id="rdw-002-big", checkpoint=json.loads(json.dumps(part["checkpoint"])))
    assert rest["boards"] == full["boards"] and rest["summary"] == full["summary"]
    bad = copy.deepcopy(plan)
    bad["waves"][1]["cap"] = 1200
    with pytest.raises(sim.SimulationError):
        sim.simulate(bad, sp, ev, pol, CLOCK, wave_id="rdw-002-big")


@pytest.mark.parametrize("status,outcome,reason,gate", [
    (404, "warning", "not_found_404", "continue"),   # 1/50 warnings is under the caller's 0.25 pause ratio
    (429, "warning", "rate_limited_429", "continue"),
    ("timeout", "failed", "timeout", "pause"),       # any failure exceeds source_down_max_failed_per_shard = 0
    ("malformed", "failed", "malformed_payload", "pause")])
def test_3_one_bad_board_does_not_stop_others(status, outcome, reason, gate):
    plan, sp, ev, pol = _big(200)
    ev[0]["page_status"] = status
    r = sim.simulate(plan, sp, ev, pol, CLOCK)
    bad = _b(r, "greenhouse:co0000")
    assert (bad["outcome"], bad["reason"], bad["cleanup_authorized"]) == (outcome, reason, False)
    assert sum(b["outcome"] == "pass" for b in r["boards"]) == 199
    gates = {s["shard_id"][:14]: s["gate_if_approved"] for s in r["shards"]}
    assert gates["greenhouse-001"] == gate and all(g == "continue" for k, g in gates.items() if k != "greenhouse-001")


def test_4_partial_board_incomplete_never_cleanup():
    r = _fixture()
    d = _b(r, "greenhouse:delta")
    assert (d["outcome"], d["reason"], d["complete_board"], d["cleanup_authorized"]) == ("warning", "partial_board", False, False)
    assert r["summary"]["cleanup_eligible_boards"] == 1 and _b(r, "ashby:echo")["cleanup_authorized"] is True
    plan, sp, ev, pol = _big(3)
    pol["partial_coverage_providers"] = ["greenhouse"]
    assert not any(b["cleanup_authorized"] for b in sim.simulate(plan, sp, ev, pol, CLOCK)["boards"])
    ev[0]["rows_seen"] = ev[0]["rows_valid"] = 0
    assert _b(sim.simulate(plan, sp, ev, _load("policy.json"), CLOCK), "greenhouse:co0000")["reason"] == "empty_board_not_proof"


def test_5_fetch_and_arrival_metrics_separate():
    s = _fixture()["summary"]
    assert s["fetch_metrics"] == {"boards_with_events": 8, "boards_complete": 3, "rows_seen": 77, "rows_valid": 77}
    assert s["arrival_metrics"] == {"boards_with_arrivals": 3, "new_jobs": 23, "reposts": 3, "duplicates": 1}
    plan, sp, ev, pol = _big(2)
    arrivals = [{"board_key": "greenhouse:co0000", "new_jobs": 500, "reposts": 0, "duplicates": 0}]
    ev[0]["page_status"] = 404  # a big arrival count never makes a failed fetch complete
    b = _b(sim.simulate(plan, sp, ev, pol, CLOCK, arrivals=arrivals), "greenhouse:co0000")
    assert b["outcome"] == "warning" and not b["complete_board"] and b["arrival"]["new_jobs"] == 500


def test_6_schema_mapping_version_required_for_complete():
    b = _b(_fixture(), "ashby:moebel")
    assert (b["outcome"], b["reason"], b["complete_board"]) == ("warning", "missing_schema_mapping_version", False)
    assert b["provider"] == "ashby" and b["token"] == "moebel"


def test_7_threshold_breaches_make_separate_alerts():
    kinds = [a["kind"] for a in _fixture()["alerts"]]
    for k in ("duplicate_repost_rate", "freshness_lag", "coverage_gap_country", "coverage_gap_occupation"):
        assert kinds.count(k) == 1, k
    plan, sp, ev, pol = _big(1)
    pol["stale_after_hours"] = 1
    r = sim.simulate(plan, sp, ev, pol, CLOCK)
    assert [a["kind"] for a in r["alerts"]] == ["stale"] and r["alerts"][0]["value"] == 2.0
    pol2 = {**pol, "stale_after_hours": 72, "duplicate_repost_rate_max": 0.9}  # caller thresholds, not built in
    arr = [{"board_key": "greenhouse:co0000", "new_jobs": 6, "reposts": 3, "duplicates": 1}]
    assert sim.simulate(plan, sp, ev, pol2, CLOCK, arrivals=arr)["alerts"] == []


def test_8_alerts_are_data_only():
    alerts = _fixture()["alerts"]
    assert alerts and all(a["sent"] is False for a in alerts)
    for a in alerts:
        assert set(a) == {"alert_id", "kind", "severity", "reason", "source_identity", "evidence_hash", "event_evidence_hash",
                          "value", "threshold", "would_notify", "sent"}
        assert set(a["would_notify"]) == {"target_type"}
    down = next(a for a in alerts if a["kind"] == "source_down")
    assert down["severity"] == "critical" and down["would_notify"]["target_type"] == "owner_pager"
    assert down["source_identity"]["board_key"] == "ashby:foxtrot" and len(down["evidence_hash"]) == 64


def test_9_missing_approval_blocks_even_when_all_pass():
    plan, sp, ev, pol = _big(10)
    for appr in (None, {"approved_by": "x"}):
        r = sim.simulate(plan, sp, ev, pol, CLOCK, approval=appr)
        assert r["summary"]["counts"]["pass"] == 10 and r["wave_gate"] == "blocked"
        assert all(s["gate"] == "blocked" for s in r["shards"]) and r["summary"]["skipped_gates"]
    good = _approved(sim.simulate(plan, sp, ev, pol, CLOCK))
    for over in ({"expires_at": "2026-12-01T12:00:00Z"}, {"scope": "registry_write"}, {"rollout_fingerprint": "0" * 64},
                 {"approval_ref": ""}):
        assert sim.simulate(plan, sp, ev, pol, CLOCK, approval={**good, **over})["wave_gate"] == "blocked"
    not_applyable = {**plan, "applyable": False}
    r = sim.simulate(not_applyable, sp, ev, pol, CLOCK, approval=good)
    assert r["wave_gate"] == "blocked" and any("#945" in x for x in r["summary"]["owner_actions_required"])


@pytest.mark.parametrize("change", [{"status": "APPLY"}, {"status": None}, {"contract_version": "registry-dry-run-v0"}])
def test_10_non_dry_run_registry_input_rejected(change):
    with pytest.raises(sim.SimulationError):
        _fixture(plan={**_load("registry_plan.json"), **change})


def test_10b_other_inputs_need_versions():
    with pytest.raises(sim.SimulationError):
        _fixture(shard_plan={**_load("shard_plan.json"), "alerts_sent": True})
    with pytest.raises(sim.SimulationError):
        _fixture(policy={k: v for k, v in _load("policy.json").items() if k != "freshness_lag_hours"})
    with pytest.raises(sim.SimulationError):
        _fixture(clock="tomorrow")


def test_11_rollback_review_covers_only_plan_adds():
    r = _fixture()
    rb = r["rollback_review"]
    adds = sorted(c["key"] for c in _load("registry_plan.json")["candidates"] if c["action"] == "add")
    assert [f"{x['ats']}:{x['token']}" for x in rb["rows"]] == adds
    assert "greenhouse:existingco" not in json.dumps(rb["rows"])  # a registry 'skip' row is never in scope
    assert rb["command"] is None and rb["status"] == "DRY_RUN_ONLY"
    review = {f"{x['ats']}:{x['token']}": x["review"] for x in rb["rows"]}
    assert review["ashby:foxtrot"] == review["ashby:golf"] == "review_removal"
    assert review["ashby:echo"] == "keep_pending_owner_review"


def test_12_checkpoint_resume_without_repeats(tmp_path):
    full = _fixture()
    part = _fixture(max_boards=4)
    assert part["checkpoint"]["next_index"] == 4 and len(part["boards"]) == 4
    rest = _fixture(checkpoint=json.loads(json.dumps(part["checkpoint"])))
    keys = [b["board_key"] for b in rest["boards"]]
    assert keys == [b["board_key"] for b in full["boards"]] and len(keys) == len(set(keys))
    assert rest["summary"] == full["summary"]
    with pytest.raises(sim.SimulationError):
        _fixture(checkpoint=part["checkpoint"], clock="2026-12-02T13:00:00Z")
    out = tmp_path / "o"
    base = ["--registry-plan", str(FIX / "registry_plan.json"), "--shard-plan", str(FIX / "shard_plan.json"),
            "--fetch-events", str(FIX / "fetch_events.json"), "--arrivals", str(FIX / "arrivals.json"),
            "--policy", str(FIX / "policy.json"), "--clock", CLOCK, "--out-dir", str(out)]
    assert sim.main(base + ["--max-boards", "3"]) == 0
    assert sim.main(base + ["--checkpoint", str(out / sim.OUTPUT_FILES["checkpoint"])]) == 0
    assert sorted(p.name for p in out.iterdir()) == sorted(sim.OUTPUT_FILES.values())
    assert sim.main(base[:-1] + [str(sim.REPO / "data" / "x")]) == 2


def test_13_negative_control_counts_plans_docs_fixtures_are_not_approval():
    r = _fixture()
    assert r["approval"]["state"] == "blocked"
    assert r["approval"]["ignored_fields"] == ["fixture_passed", "jobs_seen", "preflight_doc", "registry_plan"]
    plan, sp, ev, pol = _big(5)
    noisy = {"jobs_seen": 10_000, "registry_plan": plan, "preflight_doc": "docs/proposed/scraper_activation_preflight.md",
             "fixture_passed": True, "all_boards_passed": True}
    r = sim.simulate(plan, sp, ev, pol, CLOCK, approval=noisy)
    assert r["summary"]["counts"]["pass"] == 5 and r["wave_gate"] == "blocked"
    assert r["summary"]["live_readiness_claim"] is False


def test_future_events_ignored_and_identity_conflicts():
    r = _fixture()
    acme = _b(r, "greenhouse:acmerobotics")
    assert len(acme["evidence"]["ignored_events"]) == 1 and acme["fetch"]["page_status"] == 200
    assert _b(r, "ashby:golf")["outcome"] == "conflicting"
    plan, sp, ev, pol = _big(1)
    ev.append({**ev[0], "page_status": 404})
    assert _b(sim.simulate(plan, sp, ev, pol, CLOCK), "greenhouse:co0000")["reason"] == "contradictory_events_at_same_time"
    assert _b(r, "lever:india")["outcome"] == "blocked" and _b(r, "greenhouse:existingco")["outcome"] == "skipped"
