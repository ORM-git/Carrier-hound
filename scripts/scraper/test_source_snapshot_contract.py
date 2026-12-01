"""Offline tests for source_snapshot_contract (row 25 offline half, the gaps beside #910 and #951). SYNTHETIC payloads,
snapshot rows, registry and retention policy; hand-derived expected.json; schema files read from the repo."""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import pytest

from scripts.scraper import source_snapshot_contract as ssc

HERE = Path(__file__).resolve().parent
F = HERE / "fixtures" / "source_snapshot"
EXPECTED = json.loads((F / "expected.json").read_text(encoding="utf-8"))
NOW = "2026-12-01T00:00:00Z"


def docs():
    return {k: json.loads((F / f"{k}.json").read_text(encoding="utf-8")) for k in ("snapshots", "registry", "retention")}


def ev(d=None, replay=None, evaluate=ssc.evaluate):
    d = d or docs()
    return evaluate(d["snapshots"], d["registry"], d["retention"], NOW, replay)


def by_id(b):
    return {r["snapshotId"]: r for r in b["snapshots"]}


def check_verdicts(b):
    rows = by_id(b)
    assert {k: r["verdict"] for k, r in rows.items()} == EXPECTED["verdicts"]
    assert {k: r["problems"] for k, r in rows.items() if r["verdict"] == "rejected"} == EXPECTED["problems"]


@pytest.fixture()
def bundle():
    return ev()


def test_1_schema_round_trips_and_provenance_is_echoed(bundle):
    assert set(bundle["contractFields"]) == set(ssc.CONTRACT_FIELDS)
    assert all(v["provenance"] for v in bundle["contractFields"].values())
    snaps = docs()["snapshots"]["snapshots"]
    rows = by_id(bundle)
    for s in snaps:
        r = rows[s["snapshotId"]]
        if r["verdict"] == "valid":
            assert (r["contentHash"], r["mappingVersion"], r["payloadKind"], r["fetchedAt"]) == (
                s["payload_sha256"], s["mapping_version"], s["payload_kind"], s["fetched_at"])
            assert f"{r['provider']}:{r['boardToken']}" == s["source_key"]
    again = json.loads(json.dumps(bundle))
    assert again == bundle


def test_2_immutability_and_replay(bundle):
    rows = by_id(bundle)
    imm = {k: v for k, v in EXPECTED["immutability"].items() if k != "why"}
    assert {k: [rows[k]["immutability"]["label"], rows[k]["immutability"].get("of")] for k in imm} == imm
    assert rows["s2"]["contentHash"] != rows["s1"]["contentHash"]
    for k, out in EXPECTED["replaySameVersion"].items():
        assert rows[k]["replay"]["versionLabel"] == "same_version" and rows[k]["replay"]["normalizedOutput"] == out
    assert ev()["snapshots"] == bundle["snapshots"]  # same snapshot + same version -> same output and hash
    v2 = by_id(ev(replay="py-ingest-map-v2"))
    for k, want in EXPECTED["replayV2"].items():
        assert v2[k]["replay"]["versionLabel"] == want["label"] and v2[k]["replay"]["normalizedOutput"] == want["output"]
    assert v2["s5"]["replay"]["replayError"] and v2["s1"]["replay"]["outputHash"] != rows["s1"]["replay"]["outputHash"]
    with pytest.raises(ValueError, match="not declared"):
        ev(replay="py-ingest-map-v9")


def test_3_undeclared_versions_rejected_expired_flagged_never_removed(bundle, tmp_path):
    check_verdicts(bundle)
    rows = by_id(bundle)
    for k, (status, rule, expires) in EXPECTED["retention"].items():
        assert rows[k]["retention"] == {"status": status, "rule": rule, "expiresAt": expires, "action": "flag only; nothing is removed"}
    assert bundle["summary"]["expiredForRetention"] == ["s5", "s7"]
    before = {p: p.read_bytes() for p in F.rglob("*") if p.is_file()}
    ssc.run({k: F / f"{k}.json" for k in ("snapshots", "registry", "retention")}, NOW, None, tmp_path)
    assert {p: p.read_bytes() for p in before} == before and all(p.exists() for p in before)


def test_4_schema_drift_matches_documented_report(bundle):
    for table, want in EXPECTED["drift"].items():
        got = [[x["type"], x["contractField"], x["column"]] for x in bundle["schemaDrift"][table]["drift"]]
        assert got == want, table
        assert all(x["kind"] == "schema_drift" and x["detail"] for x in bundle["schemaDrift"][table]["drift"])
    assert bundle["dbObjectsVerified"] is False and bundle["dbObjectsLine"].startswith("DB object existence: unverified")
    with pytest.raises(ValueError):
        ssc.drift({"public.not_a_table": "supabase/migrations/20261130a_raw_source_snapshots.sql"})


@pytest.mark.parametrize("name,mutate", [
    ("snapshots", lambda d: d.pop("contractVersion")),
    ("registry", lambda d: d.update(contractVersion="registry-v0")),
    ("registry", lambda d: d["versions"]["py-ingest-map-v1"].update(description="")),
    ("registry", lambda d: d["versions"]["py-ingest-map-v1"]["normalizer"].update(kind="regex")),
    ("retention", lambda d: d.update(status="POLICY")),
    ("retention", lambda d: d["kinds"]["detail"].update(days=365)),  # beyond #910's 180-day window
])
def test_malformed_input_rejected(name, mutate):
    d = docs()
    mutate(d[name])
    with pytest.raises(ValueError):
        ev(d)


def test_bad_rows_are_rejected_not_accepted():
    d = docs()
    s = d["snapshots"]["snapshots"]
    s[0]["source_key"] = "Greenhouse:acme"
    s[1]["payload_kind"] = "page"
    s[2]["payload_ref"] = "../outside.json"
    del s[4]["ingestion_run_id"]
    rows = by_id(ev(d))
    assert all(rows[k]["verdict"] == "rejected" for k in ("s1", "s2", "s3", "s5"))


def _strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _strings(v)


def test_5_negative_controls_and_import_graph(bundle):
    for b in (bundle, ev(replay="py-ingest-map-v2")):
        for flag in ("snapshotStored", "dbWrite", "liveFetch", "storageChosen", "applied", "productionEvidence"):
            assert b[flag] is False
        assert b["evidenceBasis"] == "fixture-derived; not production evidence" and b["status"] == "DRY_RUN_ONLY"
        banned = re.compile(r"\b(stored|live|production|applied|wired)\b", re.I)
        for s in [s for s in _strings(b) if s != ssc.EVIDENCE_BASIS] + [ssc.summarize(b).replace(ssc.EVIDENCE_BASIS, "")]:
            assert not banned.search(s), s
    src = (HERE / "source_snapshot_contract.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "pathlib", "typing", "scripts", "hashlib"}
    assert "raw_snapshot_store" not in src and "raw_snapshots" not in src  # #951 / #910 code not imported or duplicated
    for word in ("smtplib", "webhook", "requests", "httpx", "urllib", "supabase.", "psycopg", "unlink", "rmtree", ".remove("):
        assert word not in src, word
    flags = [n.args[0].value for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add_argument"
             and n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str)]
    assert flags and not any("apply" in f or "disable" in f for f in flags)
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "source_snapshot_contract.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("source_snapshot_contract" in n for n in names), py.name


def test_6_mutation_accepting_undeclared_version_fails():
    src = (HERE / "source_snapshot_contract.py").read_text(encoding="utf-8")
    old = 'if s["mapping_version"] not in registry["versions"]:  # rule: declared mapping version'
    assert src.count(old) == 1
    ns = {"__name__": "source_snapshot_mutant", "__package__": "scripts.scraper", "__file__": str(HERE / "source_snapshot_contract.py")}
    exec(compile(src.replace(old, "if False:  # mutated"), "mutant", "exec"), ns)
    # Without the guard s4 is no longer rejected: either the verdict check fails or replay refuses the version.
    with pytest.raises((AssertionError, ValueError)):
        check_verdicts(ev(evaluate=ns["evaluate"]))


def test_deterministic_and_two_files_only(tmp_path):
    paths = {k: F / f"{k}.json" for k in ("snapshots", "registry", "retention")}
    for o in ("o1", "o2"):
        ssc.run(paths, NOW, "py-ingest-map-v2", tmp_path / o)
    for f in ("source_snapshot_contract.json", "source_snapshot_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["source_snapshot_contract.json", "source_snapshot_summary.md"]


def test_owner_gated_note(bundle):
    assert bundle["ownerGated"] == ["choosing storage", "creating DB objects", "connecting snapshot writes to ingestion", "checking a real store"]
    assert "NOT claimed" in ssc.__doc__ and "#951" in ssc.__doc__


def test_cli(tmp_path, capsys):
    assert ssc.main(["--snapshots", str(F / "snapshots.json"), "--registry", str(F / "registry.json"), "--retention", str(F / "retention.json"),
                     "--now", NOW, "--out-dir", str(tmp_path)]) == 0
    assert "DB object existence: unverified" in capsys.readouterr().out
