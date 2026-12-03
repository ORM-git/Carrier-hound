"""Offline tests for evidence_job_join. Sockets blocked; inputs are #970 emissions over #970 fixtures plus synthetic exports."""

import ast
import json
import socket
from pathlib import Path

import pytest

from scripts.scraper import evidence_job_join as ejj
from scripts.scraper import offline_fetch_evidence as ofe

HERE = Path(__file__).resolve().parent
FIX = HERE / "fixtures" / "evidence_job_join"
FE = HERE / "fixtures" / "fetch_evidence"
SHAPES = json.loads((FE / "expected_shapes.json").read_text(encoding="utf-8"))
T0, T1 = "2026-12-01T00:00:00Z", "2026-12-01T00:01:00Z"


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def blocked(*a, **k):
        raise AssertionError("network access attempted")
    for name in ("connect", "connect_ex", "sendto", "sendall"):
        monkeypatch.setattr(socket.socket, name, blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)


@pytest.fixture
def emitted(tmp_path):
    """#970 integration: its real emitter over its own fixtures feeds this module."""
    ofe.emit(sorted(p for p in FE.glob("*.json") if p.name != "expected_shapes.json"), tmp_path / "fe", T0, T1)
    return tmp_path / "fe"


def load(name, d=FIX):
    return json.loads((d / name).read_text(encoding="utf-8"))


def do_map(emitted, source="smartrecruiters", board="acme"):
    return ejj.map_job_keys(ejj._read_jsonl(emitted / "job_fetch_evidence.jsonl"), ejj._read_jsonl(emitted / "seen_events.jsonl"),
                            load("jobs_smartrecruiters_acme.json"), source, board)


def test_resolver_round_trip_and_fail_closed():
    assert ejj.canonical_source_id("greenhouse", "abc") == "greenhouse:abc"
    assert ejj.split_source_id("greenhouse:abc") == ("greenhouse", "abc")
    assert ejj.canonical_source_id("greenhouse", "Stripe") == ejj.canonical_source_id("Greenhouse", "stripe") == "greenhouse:stripe"
    assert ejj.split_source_id("greenhouse:Stripe") == ("greenhouse", "stripe")
    for args, code in [((None, "abc"), "missing_provider"), (("", "abc"), "missing_provider"),
                       (("workday", "abc"), "unknown_provider"), (("greenhouse", ""), "board_not_bare_token")]:
        with pytest.raises(ejj.BoardIdentityError) as e:
            ejj.canonical_source_id(*args)
        assert e.value.code == code
    with pytest.raises(ejj.BoardIdentityError) as e:
        ejj.split_source_id("abc")
    assert e.value.code == "missing_provider"


def test_evidence_board_not_bare_token_is_rejected(emitted):
    rows = ejj._read_jsonl(emitted / "job_fetch_evidence.jsonl")
    bad = json.loads(json.dumps(rows[0]))
    bad["payload"]["board"] = f"{bad['payload']['source']}:{bad['payload']['board']}"
    with pytest.raises(ejj.BoardIdentityError) as e:
        ejj.map_job_keys([bad, *rows], ejj._read_jsonl(emitted / "seen_events.jsonl"), [], "smartrecruiters", "acme")
    assert e.value.code == "board_not_bare_token"


def test_mapping_joins_bare_token_evidence_to_provider_token_jobs(emitted):
    m = do_map(emitted)
    assert m["canonicalSourceId"] == "smartrecruiters:acme"
    assert m["mapped"] == {"acme:a1": "00000000-0000-4000-8000-000000000001"}  # stored as smartrecruiters:ACME
    assert do_map(emitted, board="ACME")["mapped"] == m["mapped"]  # case-insensitive board


def test_unmapped_reported_and_omitted_neighbours_never_leak(emitted):
    m = do_map(emitted)
    assert m["unmapped"] == ["acme:a3"] and m["counts"]["unmapped"] == 1
    assert "acme:a3" not in m["mapped"]  # acme-labs and greenhouse:acme rows carry the same key: no leak


def test_ambiguous_key_reported_never_picked(emitted):
    m = do_map(emitted)
    assert m["ambiguous"] == {"acme:a2": ["00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"]}
    assert "acme:a2" not in m["mapped"] and m["counts"] == {"seenKeys": 3, "mapped": 1, "unmapped": 1, "ambiguous": 1}


def test_classifier_detects_total_or_stays_unknown():
    w = ejj.classify_sample("workable", load("workable_with_total.json"), T0, T1)
    assert w["classification"] == "sample_shows_provider_total" and w["signal"] == "total"
    assert w["evidence"]["payload"]["completeness"] == {"complete": True, "reason": "all_pages_ok_total_matches"}
    assert w["seenSetComplete"] is True
    for p, f in [("workable", "workable_unsampled.json"), ("recruitee", "recruitee_unsampled.json")]:
        c = ejj.classify_sample(p, load(f, FE), T0, T1)
        assert c["classification"] == "unknown" and c["seenSetComplete"] is False
        assert c["evidence"]["payload"]["completeness"] == {"complete": False, "reason": "total_unknown"}


@pytest.mark.parametrize("provider", ["workable", "recruitee"])
def test_no_sample_is_unknown_and_named(provider):
    c = ejj.classify_sample(provider, None, T0, T1)
    assert (c["classification"], c["seenSetComplete"], c["evidence"]) == ("unknown", False, None)
    assert c["provider"] == provider and provider in c["detail"]
    with pytest.raises(ejj.BoardIdentityError):
        ejj.classify_sample("ashby", None, T0, T1)  # single-response policy stays as #970 recorded it


def test_classifier_rows_match_970_shapes():
    for p, s in [("workable", load("workable_with_total.json")), ("recruitee", load("recruitee_unsampled.json", FE))]:
        ev = ejj.classify_sample(p, s, T0, T1)["evidence"]
        pl = ev["payload"]
        assert sorted(pl) == SHAPES["job_fetch_evidence_payload"] and sorted(pl["completeness"]) == SHAPES["completeness"]
        assert all(sorted(pg) == SHAPES["page"] for pg in pl["pages"])
        assert pl["source"] == p and pl["board"] == "acme" and ejj.validate_evidence_row(ev) == f"{p}:acme"


def test_not_imported_by_run_paths_and_no_apply_or_network():
    for f in HERE.glob("*.py"):
        if f.name in ("evidence_job_join.py", "test_evidence_job_join.py"):
            continue
        assert "evidence_job_join" not in f.read_text(encoding="utf-8"), f.name
    src = (HERE / "evidence_job_join.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    mods = {n.names[0].name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import)}
    mods |= {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module}
    assert not mods & {"httpx", "requests", "urllib", "socket", "subprocess", "psycopg", "psycopg2", "supabase"}
    assert "scripts.scraper.fetch_evidence" not in src  # #962's module is never reused
    assert not [n for n in dir(ejj) if "apply" in n.lower() or "persist" in n.lower()]


def test_deterministic_and_out_dir_only(emitted, tmp_path):
    args = ["map", "--evidence", str(emitted / "job_fetch_evidence.jsonl"), "--seen", str(emitted / "seen_events.jsonl"),
            "--jobs", str(FIX / "jobs_smartrecruiters_acme.json"), "--source", "smartrecruiters", "--board", "acme"]
    cls = ["classify", "--provider", "workable", "--sample", str(FIX / "workable_with_total.json"), "--started-at", T0, "--finished-at", T1]
    before = set(tmp_path.rglob("*")) | set(HERE.rglob("*"))
    for d in ("a", "b"):
        assert ejj.main([*args, "--out-dir", str(tmp_path / d)]) == 0
        assert ejj.main([*cls, "--out-dir", str(tmp_path / d)]) == 0
    new = (set(tmp_path.rglob("*")) | set(HERE.rglob("*"))) - before
    names = ("job_key_map.json", "provider_classification_workable.json")
    assert new == {tmp_path / d for d in "ab"} | {tmp_path / d / n for d in "ab" for n in names}
    for n in names:
        assert (tmp_path / "a" / n).read_bytes() == (tmp_path / "b" / n).read_bytes()


def test_negative_control_never_live_expiry_or_approval(emitted):
    for doc in (do_map(emitted), ejj.classify_sample("workable", load("workable_with_total.json"), T0, T1),
                ejj.classify_sample("recruitee", None, T0, T1)):
        assert doc["mode"] == "dry_run" and not (doc["livePersistence"] or doc["expiryInput"] or doc["approvalEvidence"])
    ev = ejj.classify_sample("workable", load("workable_with_total.json"), T0, T1)["evidence"]
    assert ev["provisional"]["fetchRef"].startswith("pyfe:")  # no DB uuid: cannot be handed to an RPC as-is
