"""Offline tests for alert_routing_dry_run. Sockets blocked; nothing is sent; writes go to tmp only."""

import copy
import json
import re
import socket
from pathlib import Path

import pytest

from scripts.scraper import alert_routing_dry_run as ar

FIX = Path(__file__).resolve().parent.parent / "fixtures" / "alert_routing_dry_run"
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


def _run(alerts=None, state="default", policy=None, health=None, clock=CLOCK, sim=None):
    return ar.route(sim or _load("rollout_simulation.json"), alerts or _load("rollout_alerts.json"),
                    health or _load("source_health.json"), policy or _load("policy.json"), clock,
                    _load("previous_state.json") if state == "default" else state)


def _rec(r, board, kind=None):
    return next(x for x in r["routing"]["records"] if x["board_key"] == board and (kind is None or x["kind"] == kind))


def _alerts_with(*extra):
    a = _load("rollout_alerts.json")
    a["alerts"] = a["alerts"] + list(extra)
    return a


def test_fixture_summary():
    s = _run()["routing"]["summary"]
    assert s["counts"] == {"new": 6, "ongoing": 2, "resolved": 1, "suppressed_cooldown": 1, "suppressed_duplicate": 0,
                           "blocked": 1, "conflicting": 1}
    assert (s["payload_drafts"], s["escalations"], s["runbook_entries"]) == (9, 1, 7)
    assert s["alerts_sent"] is False and s["approved"] is False and s["cleanup_actions"] == []


def test_1_new_source_down_becomes_payload_with_target_label():
    r = _run(state=None)  # no previous state: policy says all_new
    assert r["routing"]["previous_state"] == "missing_treated_as_all_new"
    rec = _rec(r, "ashby:foxtrot", "source_down")
    assert (rec["class"], rec["severity"], rec["target_label"]) == ("new", "page", "owner_pager")
    draft = next(d for d in r["payloads"]["drafts"] if "ashby:foxtrot" in d["board_keys"])
    assert draft["target_label"] == "owner_pager" and draft["severity"] == "page" and draft["type"] == "new"
    for f in ("severity", "summary", "source_identity", "board_keys", "shard_ids", "wave_id", "first_seen", "last_seen",
              "evidence_hashes", "recommended_owner_action", "contract_version"):
        assert draft[f], f
    assert draft["sent"] is False and draft["approved"] is False


def test_2_same_condition_inside_cooldown_is_suppressed():
    rec = _rec(_run(), "ashby:foxtrot", "source_down")
    assert rec["class"] == "suppressed_cooldown" and rec["target_label"] is None
    assert "30.0 min ago < cooldown 60" in rec["reason"]
    assert not any("ashby:foxtrot" in d["board_keys"] for d in _run()["payloads"]["drafts"])
    # evidence hash changes, condition persists: still the same fingerprint, still suppressed
    a = _load("rollout_alerts.json")
    for x in a["alerts"]:
        if x["kind"] == "source_down":
            x["evidence_hash"], x["event_evidence_hash"], x["alert_id"] = "1" * 64, "2" * 64, "ra-changed"
    assert _rec(_run(alerts=a), "ashby:foxtrot", "source_down")["class"] == "suppressed_cooldown"


def test_3_after_cooldown_ongoing_or_escalated_only_per_policy():
    r = _run()
    bolt = _rec(r, "greenhouse:boltlabs")
    assert bolt["class"] == "ongoing" and bolt["escalated"] and (bolt["severity"], bolt["target_label"]) == ("page", "owner_email")
    moebel = _rec(r, "ashby:moebel")
    assert moebel["class"] == "ongoing" and not moebel["escalated"] and moebel["target_label"] == "ops_channel"
    p = _load("policy.json")
    p["escalation"] = {"enabled": False, "rules": p["escalation"]["rules"]}
    p["notify_on_ongoing"] = False
    r2 = _run(policy=p)
    bolt2 = _rec(r2, "greenhouse:boltlabs")
    assert bolt2["class"] == "ongoing" and not bolt2["escalated"] and bolt2["target_label"] is None
    assert r2["routing"]["summary"]["escalations"] == 0


def test_4_resolved_produces_resolution_not_problem_alert():
    r = _run()
    echo = _rec(r, "ashby:echo")
    assert echo["class"] == "resolved"
    drafts = [d for d in r["payloads"]["drafts"] if "ashby:echo" in d["board_keys"]]
    assert [d["type"] for d in drafts] == ["resolution"]
    assert r["state"]["alerts"]["e" * 64]["state"] == "resolved"
    retired = _rec(r, "greenhouse:retired")
    assert retired["class"] == "blocked" and "unconfirmed" in retired["reason"]
    p = _load("policy.json")
    p["notify_on_resolve"] = False
    assert not any(d["type"] == "resolution" for d in _run(policy=p)["payloads"]["drafts"])


def test_5_duplicates_grouped_with_all_evidence():
    a = _load("rollout_alerts.json")
    src = next(x for x in a["alerts"] if x["kind"] == "freshness_lag")
    dup = {**copy.deepcopy(src), "alert_id": "ra-dup000000001", "evidence_hash": "9" * 64, "reason": "freshness_lag 112.0 > 48"}
    r = _run(alerts=_alerts_with(dup))
    recs = [x for x in r["routing"]["records"] if x["kind"] == "freshness_lag"]
    assert sorted(x["class"] for x in recs) == ["new", "suppressed_duplicate"]
    primary = next(x for x in recs if x["class"] == "new")
    assert {e["alert_id"] for e in primary["evidence"]} == {src["alert_id"], "ra-dup000000001"}
    draft = next(d for d in r["payloads"]["drafts"] if "greenhouse:cobalt" in d["board_keys"])
    assert "9" * 64 in draft["evidence_hashes"] and len(draft["evidence_hashes"]) == 2
    # grouping: two boards with the same kind in one shard share one draft, per-board evidence kept
    delta = next(x for x in a["alerts"] if x["kind"] == "incomplete_board" and x["source_identity"]["board_key"] == "greenhouse:delta")
    other = copy.deepcopy(delta)
    other["source_identity"]["board_key"], other["alert_id"] = "greenhouse:delta2", "ra-delta2"
    g = _run(alerts=_alerts_with(other))
    grp = next(x for x in g["routing"]["groups"] if x["class"] == "new" and x["key"][-1] == "incomplete_board")
    assert sorted(m["board_key"] for m in grp["members"]) == ["greenhouse:delta", "greenhouse:delta2"]
    assert all(m["evidence"] for m in grp["members"])


def test_6_different_source_reason_severity_not_deduped():
    a = _load("rollout_alerts.json")
    base = next(x for x in a["alerts"] if x["kind"] == "board_not_found")
    variants = [
        {**copy.deepcopy(base), "alert_id": "ra-v1", "source_identity": {**base["source_identity"], "board_key": "greenhouse:other"}},
        {**copy.deepcopy(base), "alert_id": "ra-v2", "reason": "rate_limited_429", "kind": "rate_limited"},
        {**copy.deepcopy(base), "alert_id": "ra-v3", "severity": "critical"},
    ]
    r = _run(alerts=_alerts_with(*variants), state=None)
    assert r["routing"]["summary"]["counts"]["suppressed_duplicate"] == 0
    fps = [x["fingerprint"] for x in r["routing"]["records"] if x["fingerprint"]]
    assert len(fps) == len(set(fps))


def test_7_missing_state_explicit_and_malformed_state_blocks():
    p = _load("policy.json")
    p["missing_state"] = "block"
    with pytest.raises(ar.RoutingError):
        _run(state=None, policy=p)
    bad_states = [{"contract_version": "alert-routing-state-v0", "status": "DRY_RUN_ONLY", "alerts": {}},
                  {"contract_version": "alert-routing-state-v1", "status": "LIVE", "alerts": {}},
                  {"contract_version": "alert-routing-state-v1", "status": "DRY_RUN_ONLY", "alerts": []}]
    st = _load("previous_state.json")
    first = next(iter(st["alerts"]))
    st["alerts"][first]["notify_count"] = "two"
    bad_states.append(st)
    for s in bad_states:
        with pytest.raises(ar.RoutingError):
            _run(state=s)
    assert ar.main(["--simulation", str(FIX / "rollout_simulation.json"), "--alerts", str(FIX / "rollout_alerts.json"),
                    "--source-health", str(FIX / "source_health.json"), "--policy", str(FIX / "policy.json"),
                    "--previous-state", str(FIX / "policy.json"), "--clock", CLOCK, "--out-dir", "unused"]) == 2


@pytest.mark.parametrize("kind", ["incomplete_board", "board_not_found", "rate_limited", "source_down", "conflicting_evidence"])
def test_8_never_cleanup_actions(kind):
    r = _run(state=None)
    text = json.dumps(r)
    assert all(x["cleanup_action"] is None for x in r["routing"]["records"])
    assert all(d["cleanup_action"] is None for d in r["payloads"]["drafts"])
    assert r["routing"]["summary"]["cleanup_actions"] == []
    assert not re.search(r'"(expire|archive|disable)[a-z_]*"\s*:\s*true', text)
    entries = [e for e in r["runbook"]["entries"] if e["kind"] == kind]
    for e in entries:
        assert "expire, archive or clean up jobs for this source" in e["do_not_automatically"]


def test_9_no_real_targets_or_secrets():
    r = _run(state=None)
    blob = json.dumps(r["payloads"]) + json.dumps(r["runbook"])
    assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", blob)          # email address
    assert not re.search(r"https?://", blob)                          # URL / webhook
    assert not re.search(r"(?i)(bearer|xox[abp]-|sk-[a-z0-9]|api[_-]?key|password)", blob)
    assert {d["target_label"] for d in r["payloads"]["drafts"]} <= {"owner_pager", "ops_channel", "weekly_report", "owner_email"}
    for bad in ("ops@example.com", "https://hooks.slack.com/x", "pager_token", "Ops Channel"):
        p = _load("policy.json")
        p["targets"]["ticket"] = bad
        with pytest.raises(ar.RoutingError):
            _run(policy=p)


def test_10_escalation_needs_explicit_policy_and_runbook():
    p = _load("policy.json")
    del p["escalation"]
    with pytest.raises(ar.RoutingError):
        _run(policy=p)
    p = _load("policy.json")
    p["escalation"] = {"rules": []}
    with pytest.raises(ar.RoutingError):
        _run(policy=p)
    r = _run()
    rb = next(e for e in r["runbook"]["entries"] if e["escalated"])
    assert rb["board_key"] == "greenhouse:boltlabs" and "escalate ticket -> page" in rb["evidence_to_inspect"]["escalation_reason"]
    assert rb["owner_gate"] and rb["rollback"].startswith("no automatic rollback")


def test_11_deterministic(tmp_path):
    a, b = _run(), _run()
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
    shuffled = _load("rollout_alerts.json")
    shuffled["alerts"].reverse()
    assert json.dumps(_run(alerts=shuffled), sort_keys=True) == json.dumps(a, sort_keys=True)
    out = tmp_path / "o"
    args = ["--simulation", str(FIX / "rollout_simulation.json"), "--alerts", str(FIX / "rollout_alerts.json"),
            "--source-health", str(FIX / "source_health.json"), "--policy", str(FIX / "policy.json"),
            "--previous-state", str(FIX / "previous_state.json"), "--clock", CLOCK, "--out-dir", str(out)]
    assert ar.main(args) == 0
    assert sorted(p.name for p in out.iterdir()) == sorted(ar.OUTPUT_FILES.values())
    # the written state replays: same alerts one minute later are all inside cooldown or already resolved
    later_health = {**_load("source_health.json"), "reference_time": "2026-12-02T12:01:00Z"}
    nxt = ar.route(_load("rollout_simulation.json"), _load("rollout_alerts.json"), later_health,
                   _load("policy.json"), "2026-12-02T12:01:00Z",
                   json.loads((out / ar.OUTPUT_FILES["state"]).read_text(encoding="utf-8")))
    assert nxt["routing"]["summary"]["counts"]["new"] == 0 and nxt["payloads"]["drafts"] == []
    assert ar.main(args[:-1] + [str(ar.REPO / "data" / "x")]) == 2


def test_12_negative_control_nothing_proves_sent_approved_or_live():
    r = _run()
    assert all(d["sent"] is False and d["approved"] is False for d in r["payloads"]["drafts"])
    s = r["routing"]["summary"]
    assert (s["alerts_sent"], s["approved"], s["live_claim"]) == (False, False, False)
    sim = _load("rollout_simulation.json")
    sim["wave_gate"] = sim["wave_gate_if_approved"] = "continue"
    sim["summary"]["counts"] = {"pass": 10}
    sim["docs_checklist"] = "docs/proposed/scraper_activation_preflight.md"
    sim["tests_passed"] = True
    r2 = _run(sim=sim)
    assert r2["routing"]["summary"]["alerts_sent"] is False and r2["routing"]["summary"]["approved"] is False
    a = _load("rollout_alerts.json")
    a["sent"] = True
    with pytest.raises(ar.RoutingError):
        _run(alerts=a)
    a = _load("rollout_alerts.json")
    a["alerts"][0]["sent"] = True
    assert next(x for x in _run(alerts=a)["routing"]["records"] if x["class"] == "blocked"
                and x["reason"] == "input_alert_not_marked_unsent")
    sim3 = {**_load("rollout_simulation.json"), "status": "LIVE"}
    with pytest.raises(ar.RoutingError):
        _run(sim=sim3)


def test_conflicting_when_health_reports_completed():
    r = _run()
    h = _rec(r, "lever:hotel")
    assert h["class"] == "conflicting" and h["target_label"] is None
    assert h["fingerprint"] not in r["state"]["alerts"]  # never opens an alert nobody was told about
