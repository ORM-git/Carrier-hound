"""Offline tests for raw_snapshot_store (companion to #910). Sockets blocked; nothing is fetched, written or deleted
outside tmp."""

import ast
import base64
import copy
import hashlib
import json
import socket
from pathlib import Path

import pytest

from scripts.scraper import raw_snapshot_store as rss

FIX = Path(__file__).resolve().parent.parent / "fixtures" / "raw_snapshot_store"
CLOCK = "2026-12-03T00:00:00Z"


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


def _rows():
    return _load("export.json")["rows"]


K_GH, K_ASH, K_LEV = (_rows()[i]["payload_sha256"] for i in (0, 2, 3))


def _build(export=None, config=None, replays=(), plan="default", discovery="default", clock=CLOCK):
    return rss.build(export or _load("export.json"), config or _load("config.json"), clock,
                     _load("registry_dry_run.plan.json") if plan == "default" else plan,
                     _load("career_discovery.json") if discovery == "default" else discovery, list(replays))


def _rec(r, row_id_suffix):
    return next(x for x in r["manifest"]["records"] if x["id"].endswith(row_id_suffix))


def test_1_stored_under_sha256_key_and_byte_identical_rewrite_dedupes():
    r = _build()
    rec = _rec(r, "000000000001")
    payload = open(Path(__file__).resolve().parent.parent / "fixtures" / "greenhouse-response.json", "rb").read()
    assert rec["key"] == hashlib.sha256(payload).hexdigest() == K_GH and rec["byte_size"] == len(payload)
    assert [w["result"] for w in r["manifest"]["writes"]] == ["written"] * 6 + ["duplicate", "conflict"]
    assert r["stats"]["dedupe_hits"] == 1 and r["stats"]["rows_accepted"] == 6
    assert r["stats"]["content_dedupe_hits"] == 1  # same lever bytes under two sources: one payload, two rows
    cat = rss.Catalog(_load("config.json"))
    row = _rows()[0]
    assert (cat.add(row), cat.add(copy.deepcopy(row))) == ("written", "duplicate")


def test_2_same_key_different_metadata_is_conflict_naming_both():
    r = _build()
    (c,) = r["manifest"]["conflicts"]
    assert c["existing"]["id"].endswith("000000000003") and c["incoming"]["id"].endswith("000000000008")
    assert c["differs"] == ["id", "mapping_version"] and c["identity"] == ["ashby:societedemo", "", K_ASH]
    assert _rec(r, "000000000003")["mapping_version_at_write"] == "py:a1b2c3d4e5f6"  # first row kept, never overwritten


def test_3_no_overwrite_update_or_delete_path():
    tree = ast.parse(Path(rss.__file__).read_text(encoding="utf-8"))
    names = {n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    assert not {n for n in names if any(w in n.lower() for w in ("update", "overwrite", "delete", "remove", "evict", "purge"))}
    cat = rss.Catalog(_load("config.json"))
    cat.add(_rows()[0])
    (row,) = cat.rows()
    with pytest.raises(TypeError):
        row["payload_b64"] = "AAAA"  # stored rows are read-only views
    assert isinstance(cat.rows(), tuple)
    r = _build()
    assert r["retention"]["deletes_performed"] == 0 and r["manifest"]["claims"]["deletes_performed"] == 0


def test_4_replay_deterministic_and_records_mapping_version():
    runs = _build(replays=[(K_GH, None, "py:a1b2c3d4e5f6"), (K_GH, None, "py:a1b2c3d4e5f6"),
                           (K_GH, None, "py:remap-2026-12")])["replays"]["runs"]
    a, b, c = runs
    assert a == b and a["status"] == "replayed" and a["remapped"] is False and a["jobs"] == 2
    assert a["requests_served_from_snapshot"] == ["GET https://boards-api.greenhouse.io/v1/boards/acmerobotics/jobs?content=true&pay_transparency=true"]
    assert (c["requested_mapping_version"], c["captured_mapping_version"], c["remapped"]) == ("py:remap-2026-12", "py:a1b2c3d4e5f6", True)
    assert c["parser"] == "scripts.scraper.fetchers.fetch_greenhouse" and len(c["parser_code_sha256"]) == 64
    assert all(j["last_seen_at"] == CLOCK for j in a["output"])  # caller clock, not the wall clock
    other = _build(replays=[(K_GH, None, "py:a1b2c3d4e5f6")], clock="2026-12-04T00:00:00Z")["replays"]["runs"][0]
    assert other["output_sha256"] != a["output_sha256"]  # clock is part of the replay input, recorded


def test_4b_replay_refusals():
    runs = _build(replays=[(K_LEV, None, "py:x"), (K_LEV, "lever:boltlabs", "py:x"), ("0" * 64, None, "py:x"),
                           (K_GH, None, "")])["replays"]["runs"]
    assert [r["status"] for r in runs] == ["invalid", "replayed", "invalid", "invalid"]
    assert "ambiguous" in runs[0]["reason"] and runs[2]["reason"] == "no such snapshot"


def test_5_retention_dry_run_plan_against_caller_clock(tmp_path):
    before = (FIX / "export.json").read_bytes()
    r = _build()
    plan = r["retention"]
    assert plan["status"] == "DRY_RUN_ONLY" and plan["clock"] == CLOCK and plan["deletes_performed"] == 0
    acts = {e["id"][-2:]: (e["retention_class"], e["action"]) for e in plan["entries"]}
    assert acts["02"] == ("evidence_keep", "keep_but_ttl_conflict")  # #910 TTL passed on an evidence row
    assert acts["05"] == ("rolling_1", "would_purge") and acts["04"] == ("rolling_1", "keep")
    assert acts["01"] == ("evidence_keep", "keep")
    assert (FIX / "export.json").read_bytes() == before
    early = _build(clock="2026-11-10T00:00:00Z")["retention"]
    assert {e["id"][-2:]: e["action"] for e in early["entries"]}["02"] == "keep"


@pytest.mark.parametrize("limit", ["max_snapshots_per_source", "max_bytes_per_source"])
def test_6_per_source_overflow_is_over_limit(limit):
    # room for exactly the first greenhouse row; its second row must overflow
    value = 1 if limit == "max_snapshots_per_source" else _rows()[0]["payload_bytes"] + 1
    cfg = _load("config.json")
    cfg["limits"][limit] = value
    r = _build(config=cfg)
    hits = [o for o in r["manifest"]["over_limit"] if o["limit"] == limit]
    assert hits and all(o["status"] == "OVER_LIMIT" and o["cap"] == value for o in hits)
    srcs = {o["source_key"] for o in hits}
    assert "greenhouse:acmerobotics" in srcs and all(r["stats"]["per_source"][s]["status"] == "OVER_LIMIT" for s in srcs)
    assert any(f"OVER_LIMIT greenhouse:acmerobotics: {limit}" in line for line in rss.render_summary(r).splitlines())
    assert r["stats"]["per_source"]["greenhouse:acmerobotics"]["snapshots"] == 1  # nothing evicted to make room


def test_7_one_flipped_byte_fails_verification_and_names_key(tmp_path):
    assert rss.verify(_load("export.json"))["verified"] is True
    exp = _load("export.json")
    raw = bytearray(base64.b64decode(exp["rows"][3]["payload_b64"]))
    raw[10] ^= 0x01
    exp["rows"][3]["payload_b64"] = base64.b64encode(bytes(raw)).decode()
    v = rss.verify(exp)
    assert v["verified"] is False and v["problems"] == [{"payload_sha256": K_LEV, "id": exp["rows"][3]["id"],
                                                         "problem": "stored payload does not match its key"}]
    p = tmp_path / "tampered.json"
    p.write_text(json.dumps(exp), encoding="utf-8")
    assert rss.main(["verify", "--export", str(p)]) == 1
    assert [x["id"] for x in _build(export=exp)["manifest"]["rejected"]] == [exp["rows"][3]["id"]]


def test_8_identity_and_provenance_joins():
    r = _build()
    gh = _rec(r, "000000000001")
    plan = _load("registry_dry_run.plan.json")
    assert gh["source_identity"] == {"provider": "greenhouse", "token": "acmerobotics",
                                     "board_url": "https://boards.greenhouse.io/acmerobotics",
                                     "source_url": "https://boards-api.greenhouse.io/v1/boards/acmerobotics/jobs?content=true&pay_transparency=true",
                                     "source_row": 2, "evidence_hash": "9add78200b20868382e739d51fcad09725814bf0d390b189c484377c5fcba180"}
    assert gh["provenance"] == {"registry_dry_run_record_id": f"registry-dry-run-v1:{plan['plan_fingerprint']}:greenhouse:acmerobotics",
                                "discovery_record_ids": ["career-page-discovery-v1:export-2026-11-30:2"]}
    lev = _rec(r, "000000000004")
    assert lev["source_identity"]["source_row"] is None and "not in the supplied #945" in lev["join_note"]
    bare = _build(plan=None, discovery=None)
    assert _rec(bare, "000000000001")["provenance"] == {"registry_dry_run_record_id": None, "discovery_record_ids": []}
    with pytest.raises(rss.SnapshotStoreError):
        _build(plan={"contract_version": "registry-dry-run-v0"})


def test_9_deterministic(tmp_path):
    reps = [(K_GH, None, "py:a1b2c3d4e5f6")]
    a, b = _build(replays=reps), _build(replays=reps)
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)
    shuffled = _load("export.json")
    shuffled["rows"] = shuffled["rows"][:7]  # without the conflicting row, input order must not matter
    s1 = _build(export=shuffled)
    shuffled["rows"].reverse()
    s2 = _build(export=shuffled)
    assert s1["manifest"]["records"] == s2["manifest"]["records"] and s1["retention"] == s2["retention"]
    rss.write_outputs(a, tmp_path / "1")
    rss.write_outputs(b, tmp_path / "2")
    for n in rss.OUTPUT_FILES.values():
        assert (tmp_path / "1" / n).read_bytes() == (tmp_path / "2" / n).read_bytes()


def test_10_negative_control_not_live_storage_ingestion_or_approval(tmp_path):
    r = _build(replays=[(K_GH, None, "py:a1b2c3d4e5f6")])
    assert r["manifest"]["status"] == "OFFLINE_ONLY" and r["stats"]["status"] == "OFFLINE_ONLY"
    assert r["manifest"]["claims"] == {"live_storage": False, "ingestion": False, "approval": False, "deletes_performed": 0}
    assert "Not live storage, ingestion or approval" in rss.render_summary(r)
    for bad in (rss.REPO / "data" / "x", rss.REPO / "supabase" / "x"):
        with pytest.raises(rss.SnapshotStoreError):
            rss.write_outputs(r, bad)


def test_invalid_rows_rejected_by_910_invariants():
    base = _rows()[0]
    cases = {"payload_bytes": base["payload_bytes"] + 1, "source_url": "https://u:p@boards-api.greenhouse.io/x",
             "retention_expires_at": "2027-12-28T10:00:00Z", "payload_sha256": "0" * 64}
    for f, v in cases.items():
        assert rss.row_problems({**base, f: v}), f
    assert rss.row_problems({**base, "extra": 1})


def test_cli_build(tmp_path):
    out = tmp_path / "o"
    assert rss.main(["build", "--export", str(FIX / "export.json"), "--config", str(FIX / "config.json"), "--clock", CLOCK,
                     "--registry-plan", str(FIX / "registry_dry_run.plan.json"), "--discovery", str(FIX / "career_discovery.json"),
                     "--replay", f"{K_GH}=py:a1b2c3d4e5f6", "--out-dir", str(out)]) == 0
    assert sorted(p.name for p in out.iterdir()) == sorted(rss.OUTPUT_FILES.values())
