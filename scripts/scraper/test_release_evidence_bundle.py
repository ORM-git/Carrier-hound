"""Offline tests for release_evidence_bundle. Sockets blocked; fixtures are copied to tmp before any mutation."""

import hashlib
import json
import shutil
import socket
from pathlib import Path

import pytest

from scripts.scraper import release_evidence_bundle as reb

FIX = Path(__file__).resolve().parent.parent / "fixtures" / "release_evidence_bundle"


def _blocked(*a, **k):
    raise AssertionError("network access attempted")


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    for name in ("connect", "connect_ex", "sendto", "sendall"):
        monkeypatch.setattr(socket.socket, name, _blocked)
    monkeypatch.setattr(socket, "create_connection", _blocked)
    monkeypatch.setattr(socket, "getaddrinfo", _blocked)


@pytest.fixture
def fx(tmp_path):
    d = tmp_path / "fx"
    shutil.copytree(FIX, d)
    return d


def _manifest(d):
    return json.loads((d / "artifacts.json").read_text(encoding="utf-8"))


def _entry(m, t):
    return next(e for e in m["artifacts"] if e["type"] == t)


def _edit(d, t, fn, rehash=True):
    """Mutate one artifact; re-pin its hash so only the intended check can fail."""
    m = _manifest(d)
    e = _entry(m, t)
    p = d / e["path"]
    art = json.loads(p.read_text(encoding="utf-8"))
    fn(art)
    p.write_text(json.dumps(art, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    if rehash:
        e["sha256"] = hashlib.sha256(p.read_bytes()).hexdigest()
    (d / "artifacts.json").write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8", newline="\n")


def _build(d):
    return reb.build(_manifest(d), d)


def _check(r, name):
    return next(c for c in r["bundle"]["integrity_checks"] + r["bundle"]["cross_checks"] if c["check"] == name)


def test_1_complete_fixture_set_owner_review_required():
    r = reb.build(_manifest(FIX), FIX)
    b = r["bundle"]
    assert b["status"] == "OWNER_REVIEW_REQUIRED" and b["blocked_gates"] == []
    assert all(c["result"] == "passed" for c in b["integrity_checks"] + b["cross_checks"])
    assert len(b["cross_checks"]) == 10 and all(a["verified"] for a in b["artifacts"])
    assert {g["gate"] for g in b["owner_gates"]} == {"merge_stack", "registry_write", "live_verification_wave",
                                                     "live_canary_rollout", "alert_delivery", "adapter_build", "country_rollout"}
    assert b["pr_refs"] == [933, 937, 939, 943, 944, 945, 946, 947]


@pytest.mark.parametrize("missing", ["coverage_matrix", "rollout_alerts", "alert_routing_dry_run"])
def test_2_missing_artifact_blocks_and_names_type(fx, missing):
    m = _manifest(fx)
    m["artifacts"] = [e for e in m["artifacts"] if e["type"] != missing]
    b = reb.build(m, fx)["bundle"]
    assert b["status"] == "BLOCKED"
    assert any(c["check"] == "missing_artifact" and c["evidence"]["type"] == missing for c in b["integrity_checks"])
    assert b["cross_checks"] == []


def test_2b_unreadable_artifact_blocks(fx):
    (fx / _entry(_manifest(fx), "shard_plan")["path"]).unlink()
    b = _build(fx)["bundle"]
    assert b["status"] == "BLOCKED" and any(c["check"] == "artifact_unreadable" for c in b["integrity_checks"])


def test_3_hash_mismatch_blocks_and_names_artifact(fx):
    _edit(fx, "registry_dry_run", lambda a: a.update(analysis_date="2026-12-02"), rehash=False)
    b = _build(fx)["bundle"]
    c = next(c for c in b["integrity_checks"] if c["check"] == "hash_mismatch")
    assert b["status"] == "BLOCKED" and c["evidence"]["type"] == "registry_dry_run"
    assert c["evidence"]["path"] == "artifacts/registry_dry_run.plan.json"


@pytest.mark.parametrize("t,change", [
    ("registry_dry_run", lambda a: a.update(status="APPLIED")),
    ("rollout_simulation", lambda a: a.update(status="LIVE")),
    ("alert_routing_dry_run", lambda a: a.update(status="ACTIVATED")),
    ("shard_plan", lambda a: a.update(enabled=True)),
    ("rollout_alerts", lambda a: a.update(sent=True)),
    ("coverage_matrix", lambda a: a.update(live_coverage_claim=True)),
])
def test_4_live_applied_activated_blocks(fx, t, change):
    _edit(fx, t, change)
    b = _build(fx)["bundle"]
    assert b["status"] == "BLOCKED"
    assert any(c["check"] in ("live_or_unknown_status", "non_live_marker_missing") and c["evidence"]["type"] == t
               for c in b["integrity_checks"])


@pytest.mark.parametrize("declared", ["APPROVED", "READY_FOR_LIVE", "ENABLED", None])
def test_4b_declared_status_must_be_allowlisted(fx, declared):
    m = _manifest(fx)
    _entry(m, "career_discovery")["status"] = declared
    b = reb.build(m, fx)["bundle"]
    assert b["status"] == "BLOCKED" and any(c["check"] == "live_or_unknown_status" for c in b["integrity_checks"])


@pytest.mark.parametrize("how", ["manifest_missing", "manifest_unknown", "artifact_unknown"])
def test_5_contract_version_missing_or_unknown_blocks(fx, how):
    m = _manifest(fx)
    if how == "manifest_missing":
        _entry(m, "shard_plan")["contract_version"] = None
    elif how == "manifest_unknown":
        _entry(m, "shard_plan")["contract_version"] = "ingest-scale-plan-v9"
    else:
        _edit(fx, "shard_plan", lambda a: a.update(contract_version="ingest-scale-plan-v9"))
        m = _manifest(fx)
        _entry(m, "shard_plan")["contract_version"] = "ingest-scale-plan-v9"
    b = reb.build(m, fx)["bundle"]
    assert b["status"] == "BLOCKED"
    assert any(c["check"].startswith("contract_version") and c["evidence"]["type"] == "shard_plan" for c in b["integrity_checks"])


@pytest.mark.parametrize("t,fn,field", [
    ("shard_plan", lambda a: a["entries"][0].update(shard_id="ashby-999-ffffffffff"), "shard_id"),
    ("rollout_simulation", lambda a: a["boards"][0].update(source_row=99), "source_row"),
    ("verified_board_proposals", lambda a: a["records"][0].update(evidence_hash="0" * 64), "evidence_hash"),
    ("registry_dry_run", lambda a: next(c for c in a["candidates"] if c["kind"] == "verified_board_proposal")["normalized"]
     .update(board_url="https://boards.greenhouse.io/other"), "board_url"),
])
def test_6_board_identity_mismatch_conflicting_with_both_records(fx, t, fn, field):
    _edit(fx, t, fn)
    r = _build(fx)
    c = _check(r, "board_identity")
    assert r["bundle"]["status"] == "BLOCKED" and c["result"] == "conflicting"
    hit = next(x for x in c["evidence"]["conflicts"] if x["field"] == field)
    assert {hit["a"]["artifact"], hit["b"]["artifact"]} >= {t} and hit["a"]["value"] != hit["b"]["value"]
    assert hit["a"]["artifact"] != hit["b"]["artifact"]


def test_7_registry_adds_vs_rollout_boards(fx):
    _edit(fx, "rollout_simulation", lambda a: a.update(boards=a["boards"][:1]))
    r = _build(fx)
    c = _check(r, "registry_adds_vs_rollout")
    assert r["bundle"]["status"] == "BLOCKED" and c["result"] == "conflicting"
    assert len(c["evidence"]["a"]["value"]) == 2 and len(c["evidence"]["b"]["value"]) == 1


def test_8_rollout_alerts_vs_routing_records(fx):
    _edit(fx, "rollout_alerts", lambda a: a["alerts"].append({**a["alerts"][0], "alert_id": "ra-extra0000001"}))
    r = _build(fx)
    c = _check(r, "rollout_alerts_vs_routing")
    assert r["bundle"]["status"] == "BLOCKED" and c["result"] == "conflicting"
    assert "ra-extra0000001" in c["evidence"]["a"]["value"] and "ra-extra0000001" not in c["evidence"]["b"]["value"]
    _edit(fx, "rollout_alerts", lambda a: a["alerts"].pop())
    _edit(fx, "alert_routing_dry_run", lambda a: a["summary"].update(suppressed=3))
    assert _check(_build(fx), "routing_suppressed_and_groups")["result"] == "conflicting"


def test_9_approval_template_always_blank(fx):
    for r in (reb.build(_manifest(FIX), FIX), _build_blocked(fx)):
        t = r["approval_template"]
        assert (t["approved_by"], t["approved_at"], t["approval_ref"]) == ("", "", "")
        assert all(g["decision"] == "" for g in t["gates"])
        assert t["bundle_sha256"] == r["bundle"]["bundle_sha256"]


def _build_blocked(d):
    m = _manifest(d)
    m["artifacts"] = m["artifacts"][1:]
    return reb.build(m, d)


def test_10_tamper_evidence(fx, tmp_path):
    out = tmp_path / "out"
    assert reb.main(["bundle", "--manifest", str(fx / "artifacts.json"), "--out-dir", str(out)]) == 0
    bundle_p = out / "release_bundle_manifest.json"
    assert reb.main(["verify", "--manifest", str(fx / "artifacts.json"), "--bundle", str(bundle_p)]) == 0
    art = fx / _entry(_manifest(fx), "rollout_alerts")["path"]
    data = bytearray(art.read_bytes())
    data[-2] = ord(" ") if data[-2] != ord(" ") else ord("\t")  # one byte
    art.write_bytes(bytes(data))
    r = reb.verify(json.loads(bundle_p.read_text(encoding="utf-8")), _manifest(fx), fx)
    assert not r["verified"] and r["problems"] == ["artifact_modified:rollout_alerts"]
    assert reb.main(["verify", "--manifest", str(fx / "artifacts.json"), "--bundle", str(bundle_p)]) == 1
    forged = json.loads(bundle_p.read_text(encoding="utf-8"))
    forged["status"] = "APPROVED"
    assert "bundle_manifest_modified" in reb.verify(forged, _manifest(fx), fx)["problems"]


def test_11_deterministic(fx, tmp_path):
    a = reb.build(_manifest(FIX), FIX)
    b = reb.build(_manifest(fx), fx)
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
    reb.write_outputs(a, tmp_path / "1")
    reb.write_outputs(b, tmp_path / "2")
    for n in reb.OUTPUT_FILES:
        assert (tmp_path / "1" / n).read_bytes() == (tmp_path / "2" / n).read_bytes()
    m = _manifest(fx)
    m["generated_at"] = "2026-12-03T00:00:00Z"
    assert reb.build(m, fx)["bundle"]["bundle_sha256"] != a["bundle"]["bundle_sha256"]
    with pytest.raises(reb.BundleError):
        reb.build({**_manifest(fx), "generated_at": "soon"}, fx)
    with pytest.raises(reb.BundleError):
        reb.write_outputs(a, reb.REPO / "data" / "x")


def test_12_negative_control_nothing_counts_as_approval_or_live(fx):
    r = reb.build(_manifest(FIX), FIX)
    b = r["bundle"]
    assert b["status"] not in ("APPROVED", "READY_FOR_LIVE")
    assert b["claims"] == {"approved": False, "activated": False, "live_evidence": False, "alerts_delivered": False}
    assert all(g["status"] == "owner_approval_required" for g in b["owner_gates"])
    assert "owner approval" in r["summary"]["not_claimed"] and "live readiness" in r["summary"]["not_claimed"]
    # a registry plan carrying a (fixture) approval, a passing simulation and payload drafts change no gate or claim
    _edit(fx, "registry_dry_run", lambda a: a.update(applyable=True, approval={"state": "approved_for_owner_apply"}))
    _edit(fx, "rollout_simulation", lambda a: a.update(wave_gate="continue", wave_gate_if_approved="continue"))
    r2 = _build(fx)
    assert r2["bundle"]["claims"] == b["claims"]
    assert {g["gate"] for g in r2["bundle"]["owner_gates"]} == {g["gate"] for g in b["owner_gates"]}
    assert r2["approval_template"]["approved_by"] == ""
    # extra manifest entries naming docs or test results are unknown types, never evidence of approval
    m = _manifest(fx)
    m["artifacts"].append({"type": "owner_approval", "path": "artifacts.json", "status": "APPROVED"})
    assert reb.build(m, fx)["bundle"]["status"] == "BLOCKED"


def test_source_policy_active_hits_block(fx):
    """Real finding: #943's checker on a tree with #883 + #890 merged reports active_code_path (unreviewed deny-lists)."""
    shutil.copy(fx / "policy_preflight.merged_tree_active.json", fx / _entry(_manifest(fx), "policy_preflight")["path"])
    m = _manifest(fx)
    _entry(m, "policy_preflight")["sha256"] = hashlib.sha256((fx / _entry(m, "policy_preflight")["path"]).read_bytes()).hexdigest()
    r = reb.build(m, fx)
    c = _check(r, "source_policy_preflight")
    assert r["bundle"]["status"] == "BLOCKED" and c["result"] == "blocked"
    assert c["evidence"]["active_code_path"]["linkedin"] > 0 and c["evidence"]["active_code_path"]["jobspy"] == 0
