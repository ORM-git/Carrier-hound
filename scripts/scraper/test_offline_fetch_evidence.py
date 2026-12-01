"""Offline tests for offline_fetch_evidence. Sockets blocked; fixtures are synthetic and read-only."""

import ast
import json
import socket
from pathlib import Path

import pytest

from scripts.scraper import offline_fetch_evidence as ofe

FIX = Path(__file__).resolve().parent / "fixtures" / "fetch_evidence"
T0, T1 = "2026-12-01T00:00:00Z", "2026-12-01T00:01:00Z"
SHAPES = json.loads((FIX / "expected_shapes.json").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def blocked(*a, **k):
        raise AssertionError("network access attempted")
    for name in ("connect", "connect_ex", "sendto", "sendall"):
        monkeypatch.setattr(socket.socket, name, blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)


def run(name):
    return ofe.build_records(json.loads((FIX / f"{name}.json").read_text(encoding="utf-8")), T0, T1)


def fixtures():
    return sorted(p for p in FIX.glob("*.json") if p.name != "expected_shapes.json")


def test_complete_multipage_provider_total():
    r = run("sr_complete_multipage")
    ev, s = r["evidence"]["payload"], r["summary"]["provisional"]
    assert ev["completeness"] == {"complete": True, "reason": "all_pages_ok_total_matches"}
    assert len(ev["pages"]) == 2 and ev["reportedTotal"] == 3 == ev["mappedJobs"]
    assert s["seenSetComplete"] is True and s["completenessReasonCopy"] == "all_pages_ok_total_matches"
    assert s["seenEventsPersisted"] == len(r["seen"]) == 3
    assert [e["provisional"]["jobKey"] for e in r["seen"]] == ["acme:a1", "acme:a2", "acme:a3"]
    assert run("gh_complete")["summary"]["provisional"]["seenSetComplete"] is True


@pytest.mark.parametrize("name,reason,detail", [
    ("sr_page_error", "page_error", "page 1 error (HTTP 503)"),
    ("sr_missing_page", "page_gap", "missing page(s) 1"),
])
def test_page_error_or_missing_page_fails_closed(name, reason, detail):
    r = run(name)
    assert r["evidence"]["payload"]["completeness"] == {"complete": False, "reason": reason}
    assert detail in r["evidence"]["provisional"]["reasonDetail"]
    assert r["summary"]["provisional"]["seenSetComplete"] is False
    assert r["seen"] == [] and r["summary"]["payload"]["skippedNoEvidence"] == 2


def test_seen_count_below_provider_total():
    r = run("gh_count_mismatch")
    assert r["evidence"]["payload"]["completeness"] == {"complete": False, "reason": "total_mismatch"}
    assert "seen 2 mapped / 2 returned vs provider total 3" in r["evidence"]["provisional"]["reasonDetail"]
    assert r["summary"]["provisional"]["seenSetComplete"] is False


@pytest.mark.parametrize("name", ["ashby_ok", "lever_ok"])
def test_single_response_never_seen_set_complete(name):
    r = run(name)
    ev = r["evidence"]
    assert ev["payload"]["pages"][0]["httpStatus"] == 200 and ev["payload"]["reportedTotal"] is None
    assert ev["payload"]["completeness"]["reason"] == "single_response_source"  # TS verdict mirrored, not re-decided
    assert ev["provisional"]["evidenceClass"] == "single_response_source"
    assert r["summary"]["provisional"]["seenSetComplete"] is False


@pytest.mark.parametrize("name", ["workable_unsampled", "recruitee_unsampled"])
def test_unsampled_providers_stay_unknown(name):
    r = run(name)
    assert r["evidence"]["provisional"]["evidenceClass"] == "unknown_unsampled"
    assert r["evidence"]["payload"]["completeness"] == {"complete": False, "reason": "total_unknown"}
    assert r["summary"]["provisional"]["seenSetComplete"] is False and r["seen"] == []


def test_mapping_version_on_every_evidence_row(tmp_path):
    ofe.emit(fixtures(), tmp_path, T0, T1)
    rows = [json.loads(l) for l in (tmp_path / "job_fetch_evidence.jsonl").read_text().splitlines()]
    assert len(rows) == len(fixtures())
    assert all(r["payload"]["schemaMappingVersion"] == ofe.PY_INGEST_MAPPING_VERSION for r in rows)


def test_rows_match_ts_lane_shapes_field_for_field(tmp_path):
    ofe.emit(fixtures(), tmp_path, T0, T1)
    read = lambda n: [json.loads(l)["payload"] for l in (tmp_path / n).read_text().splitlines()]
    evs, seen, sums = read("job_fetch_evidence.jsonl"), read("seen_events.jsonl"), read("job_seen_set_summaries.jsonl")
    assert seen, "fixtures must include complete fetches"
    for ev in evs:
        assert sorted(ev) == SHAPES["job_fetch_evidence_payload"]
        assert sorted(ev["completeness"]) == SHAPES["completeness"]
        assert ev["completeness"]["reason"] in SHAPES["reasons_complete" if ev["completeness"]["complete"] else "reasons_incomplete"]
        assert ev["version"] == "fetch-evidence-v1" and ev["pipeline"] == "python"
        for p in ev["pages"]:
            assert sorted(p) == SHAPES["page"] and p["status"] in SHAPES["page_status"]
    for s in seen:
        assert sorted(s) == SHAPES["seen_event_payload"] and s["kind"] == "seen" and s["version"] == SHAPES["seen_event_version"]
    for s in sums:
        assert sorted(s) == SHAPES["job_seen_set_summary_payload"]
        assert all(isinstance(v, int) and v >= 0 for k, v in s.items() if k != "fetchId")


def test_writes_only_into_out_dir_and_no_apply_path(tmp_path):
    out = tmp_path / "out"
    before = {p for p in tmp_path.rglob("*")} | {p for p in FIX.rglob("*")}
    fix_bytes = {p: p.read_bytes() for p in fixtures()}
    ofe.emit(fixtures(), out, T0, T1)
    after = {p for p in tmp_path.rglob("*")} | {p for p in FIX.rglob("*")}
    assert {p for p in after - before} == {out, *(out / n for n in (
        "job_fetch_evidence.jsonl", "seen_events.jsonl", "job_seen_set_summaries.jsonl", "manifest.json"))}
    assert all(p.read_bytes() == b for p, b in fix_bytes.items())
    src = Path(ofe.__file__).read_text(encoding="utf-8")
    imported = {n.names[0].name.split(".")[0] for n in ast.walk(ast.parse(src)) if isinstance(n, ast.Import)}
    imported |= {n.module.split(".")[0] for n in ast.walk(ast.parse(src)) if isinstance(n, ast.ImportFrom) and n.module}
    assert not imported & {"httpx", "requests", "urllib", "psycopg", "psycopg2", "supabase", "socket", "subprocess"}
    assert not [n for n in dir(ofe) if "apply" in n.lower() or "persist" in n.lower()]
    run_ingestion = (Path(ofe.__file__).parent / "run_ingestion.py").read_text(encoding="utf-8")
    assert "offline_fetch_evidence" not in run_ingestion


def test_deterministic(tmp_path):
    ofe.emit(fixtures(), tmp_path / "a", T0, T1)
    ofe.emit(list(reversed(fixtures())), tmp_path / "b", T0, T1)
    for n in ("job_fetch_evidence.jsonl", "seen_events.jsonl", "job_seen_set_summaries.jsonl", "manifest.json"):
        assert (tmp_path / "a" / n).read_bytes() == (tmp_path / "b" / n).read_bytes()


def test_negative_control_output_is_not_live_or_approval(tmp_path):
    m = ofe.emit(fixtures(), tmp_path, T0, T1)
    assert m["mode"] == "dry_run" and not (m["livePersistence"] or m["expiryInput"] or m["approvalEvidence"])
    # Without DB-generated uuids no row can be handed to the RPCs or the row 80 consumer as-is.
    for n in ("job_fetch_evidence.jsonl", "seen_events.jsonl", "job_seen_set_summaries.jsonl"):
        for line in (tmp_path / n).read_text().splitlines():
            row = json.loads(line)
            assert "provisional" in row and row["provisional"]["fetchRef"].startswith("pyfe:")
            assert row["payload"].get("fetchId") is None and row["payload"].get("jobId") is None


def test_rejects_bad_timestamps_and_provider():
    fx = json.loads((FIX / "gh_complete.json").read_text(encoding="utf-8"))
    with pytest.raises(ValueError):
        ofe.build_records(fx, T1, T0)
    with pytest.raises(ValueError):
        ofe.build_records({**fx, "provider": "custom"}, T0, T1)


def test_cli(tmp_path, capsys):
    assert ofe.main(["--fixture", str(FIX / "gh_complete.json"), "--out-dir", str(tmp_path), "--started-at", T0, "--finished-at", T1]) == 0
    assert json.loads(capsys.readouterr().out)["fetches"] == 1
