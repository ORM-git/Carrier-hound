"""Offline tests for registry_dry_run. Sockets are blocked; writes go to tmp only; the real registry is read, never written."""

import copy
import json
import socket
from pathlib import Path

import pytest

from scripts.scraper import registry_dry_run as rdr

FIX = Path(__file__).resolve().parent.parent / "fixtures" / "registry_dry_run"
DATE = "2026-12-01"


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


def _plan(approval=None, waves=None, registry=None, **kw):
    return rdr.build_plan(registry if registry is not None else _load("registry.json"), rdr.REGISTRY_SCHEMA,
                          waves if waves is not None else [_load("wave_001.json")], DATE,
                          discovery=kw.get("discovery", _load("discovery_report.json")),
                          matrix=kw.get("matrix", _load("ats_coverage_matrix.json")), approval=approval)


def _approval(plan, **over):
    return {"contract_version": rdr.APPROVAL_CONTRACT, "scope": "registry_write", "plan_fingerprint": plan["plan_fingerprint"],
            "approved_by": "owner", "approved_at": "2026-11-30T00:00:00Z", "expires_at": "2026-12-31T00:00:00Z",
            "approval_ref": "issue-1", **over}


def _c(plan, row, kind="verified_board_proposal"):
    return next(c for c in plan["candidates"] if c["normalized"].get("source_row") == row and c["kind"] == kind)


def _wave_with(**over):
    w = _load("wave_001.json")
    rec = copy.deepcopy(w["records"][0])
    rec.update(over)
    w["records"] = [rec]
    return w


def test_fixture_counts_and_status():
    p = _plan()
    assert p["status"] == "DRY_RUN_ONLY" and p["applyable"] is False
    assert p["summary"]["counts"] == {"add": 2, "update": 1, "skip": 1, "conflict": 4, "blocked": 4, "invalid": 4}
    assert p["versions"] == {"dry_run": "registry-dry-run-v1", "registry_schema": "ats-company-registry-list-v1",
                             "proposal": "verified-board-pipeline-v1", "discovery": "career-page-discovery-v1",
                             "matrix": "ats-coverage-matrix-v1"}


def test_1_fully_evidenced_verified_proposal_is_add():
    c = _c(_plan(), 2)
    assert c["action"] == "add" and c["key"] == "greenhouse:acmerobotics"
    assert c["normalized"]["board_url"] == "https://boards.greenhouse.io/acmerobotics"
    assert c["provenance"]["company_name"] == "Acme Robotics" and c["evidence"][0]["from"] == "proposal"


def test_2_discovery_only_records_stay_blocked():
    p = _plan()
    for row in (2, 20, 21):
        d = _c(p, row, "career_page_discovery")
        assert d["action"] == "blocked" and d["reasons"][0].startswith("discovery_only")
        assert d["key"] is None
    assert _c(p, 2, "career_page_discovery")["provenance"]["superseded_by_verified_proposal"] == ["greenhouse:acmerobotics"]
    assert _c(p, 21, "career_page_discovery")["provenance"]["superseded_by_verified_proposal"] == []
    only_discovery = _plan(waves=[])
    assert only_discovery["summary"]["counts"]["add"] == 0 and only_discovery["waves"] == []


@pytest.mark.parametrize("over,reason", [
    ({"provider": ""}, "missing_provider"),
    ({"token": None}, "missing_token"),
    ({"board_url": ""}, "missing_board_url"),
    ({"http_status": 404}, "http_status_not_200"),
    ({"sample_job_count": 0}, "missing_sample_job_evidence"),
    ({"evidence_hash": ""}, "missing_evidence_hash"),
    ({"board_url": "not a url"}, "malformed_board_url:ambiguous"),
    ({"board_url": "https://acme-robotics.example/careers"}, "malformed_board_url:website_only"),
])
def test_3_missing_evidence_is_invalid_with_reason(over, reason):
    p = _plan(waves=[_wave_with(**over)], discovery=None)
    (c,) = p["candidates"]
    assert c["action"] == "invalid" and reason in c["reasons"]


def test_3b_unverified_status_is_blocked():
    c = _c(_plan(), 10)
    assert c["action"] == "blocked" and c["reasons"] == ["not_verified:unverified"]


def test_4_existing_duplicate_is_skipped():
    c = _c(_plan(), 3)
    assert c["action"] == "skip" and c["reasons"] == ["exact_duplicate_already_registered"]
    assert [e["from"] for e in c["evidence"]] == ["proposal", "registry"]
    p = _plan(waves=[_load("wave_001.json"), {**_load("wave_001.json"), "wave": 2}])
    assert p["summary"]["counts"]["add"] == 2  # the same proposal twice is added once
    assert sum(c["action"] == "skip" and c["reasons"][0].startswith("duplicate_proposal") for c in p["candidates"]) >= 2


def test_5_conflicts_keep_both_evidence_records():
    p = _plan()
    name = _c(p, 4)
    assert name["action"] == "conflict" and name["reasons"] == ["company_name_mismatch"]
    assert name["evidence"][1] == {"from": "registry", "record": _load("registry.json")[1]}
    tok = _c(p, 5)
    assert tok["reasons"] == ["provider_token_conflict"] and tok["evidence"][1]["record"]["token"] == "cobalt"
    d6, d7 = _c(p, 6), _c(p, 7)
    assert d6["reasons"] == d7["reasons"] == ["domain_conflict"]
    assert d6["evidence"][1]["record"]["source_row"] == 7 and d7["evidence"][1]["record"]["source_row"] == 6


def test_6_unsupported_provider_invalid_never_adapter_candidate():
    p = _plan()
    assert _c(p, 8)["reasons"] == ["unsupported_provider:workable"]
    assert _c(p, 13)["reasons"] == ["unsupported_provider:smartrecruiters"]
    assert p["summary"]["unsupported_providers"] == ["smartrecruiters", "workable"]
    assert "adapter" not in json.dumps(p)


@pytest.mark.parametrize("over,problem", [
    (None, "approval_manifest_missing"),
    ({"plan_fingerprint": "0" * 64}, "approval_plan_fingerprint_mismatch"),
    ({"expires_at": "2026-11-30T12:00:00Z"}, "approval_expired_or_not_yet_valid"),
    ({"approved_at": "2026-12-05T00:00:00Z"}, "approval_expired_or_not_yet_valid"),
    ({"approved_by": " "}, "approval_approved_by_missing"),
    ({"approval_ref": None}, "approval_approval_ref_missing"),
    ({"scope": "workflow_change"}, "approval_scope_not_registry_write"),
    ({"contract_version": "v0"}, "approval_contract_mismatch"),
])
def test_7_missing_or_mismatched_approval_blocks_apply(over, problem, tmp_path):
    base = _plan()
    p = _plan(approval=None if over is None else _approval(base, **over))
    assert p["applyable"] is False and problem in p["approval"]["problems"]
    rdr.write_outputs(p, _load("registry.json"), tmp_path)
    reg = json.loads((tmp_path / "DRY_RUN_ONLY.registry.json").read_text(encoding="utf-8"))
    assert reg["entries"] is None and reg["applyable"] is False and problem in reg["withheld_reason"]


def test_7b_valid_approval_for_this_exact_plan_only():
    base = _plan()
    ok = _plan(approval=_approval(base))
    assert ok["applyable"] is True and ok["status"] == "DRY_RUN_ONLY"
    art = rdr.registry_artifact(ok, _load("registry.json"))
    assert isinstance(art, dict) and art["status"] == "DRY_RUN_ONLY"  # wrapped: never a drop-in bare list
    added = [e for e in art["entries"] if e["id"] in ("greenhouse-acmerobotics", "ashby-moebel")]
    assert len(added) == 2 and all(e["enabled"] is False and "country_hint" not in e for e in added)
    changed = _plan(approval=_approval(base), waves=[_wave_with()])  # different plan, same manifest
    assert changed["applyable"] is False


def test_8_deterministic_and_wave_caps():
    assert json.dumps(_plan(), sort_keys=True) == json.dumps(_plan(), sort_keys=True)
    assert (rdr.FIRST_WAVE_CAP, rdr.LATER_WAVE_CAP) == (200, 1000)
    base = _wave_with()
    recs = []
    for i in range(1, 1302):
        r = copy.deepcopy(base["records"][0])
        r.update(source_row=i, token=f"co{i:04d}", company_name=f"Co {i}", board_id=f"greenhouse:co{i:04d}",
                 board_url=f"https://boards.greenhouse.io/co{i:04d}", original_website_url=f"https://co{i}.example")
        recs.append(r)
    p = _plan(waves=[{**base, "records": recs}], discovery=None, registry=[])
    assert [(w["cap"], w["count"]) for w in p["waves"]] == [(200, 200), (1000, 1000), (1000, 101)]
    assert p["waves"][0]["keys"][0] == "greenhouse:co0001"
    assert len({w["wave_id"] for w in p["waves"]}) == 3


def test_9_rollback_removes_only_added_rows_and_restores_updates():
    registry = _load("registry.json")
    p = _plan(approval=_approval(_plan()))
    applied = rdr.registry_artifact(p, registry)["entries"]
    rb = rdr.rollback_artifact(p, registry)
    assert [(r["id"], r["source_row"]) for r in rb["remove"]] == [("greenhouse-acmerobotics", 2), ("ashby-moebel", 11)]
    assert all(len(r["evidence_hash"]) == 64 for r in rb["remove"])
    assert rb["restore"] == [registry[3]]
    assert applied[3]["target"] == "hotel"  # update applied
    assert rdr.apply_rollback(applied, rb) == registry
    # a same-id row that is enabled (not ours) is left alone
    foreign = applied + [{**applied[-1], "enabled": True}]
    assert len(rdr.apply_rollback(foreign, rb)) == len(registry) + 1


def test_10_unicode_preserved(tmp_path):
    p = _plan(approval=_approval(_plan()))
    c = _c(p, 11)
    assert c["provenance"]["company_name"] == "Größe Möbel GmbH"
    assert c["provenance"]["original_website_url"] == "https://möbel.example"
    assert c["normalized"]["domain"] == "xn--mbel-5qa.example" and c["normalized"]["company_name"] == "grösse möbel gmbh"  # casefold: ß -> ss
    assert c["evidence"][0]["record"]["evidence"][0]["note"] == "Prüfung: synthetische Daten, 採用"
    assert _c(p, 20, "career_page_discovery")["provenance"]["company_name"] == "Kilo Café"
    rdr.write_outputs(p, _load("registry.json"), tmp_path)
    text = (tmp_path / "DRY_RUN_ONLY.registry.json").read_text(encoding="utf-8")
    assert '"name": "Größe Möbel GmbH"' in text


def test_11_real_registry_is_never_an_output(tmp_path):
    p = _plan()
    for bad in (rdr.REAL_REGISTRY, rdr.REAL_REGISTRY.parent, rdr.REPO / ".github" / "x"):
        with pytest.raises(rdr.DryRunError):
            rdr.write_outputs(p, _load("registry.json"), bad)
    assert rdr.main(["--registry", str(FIX / "registry.json"), "--registry-schema", rdr.REGISTRY_SCHEMA,
                     "--waves", str(FIX / "wave_001.json"), "--analysis-date", DATE,
                     "--out-dir", str(rdr.REAL_REGISTRY)]) == 2
    assert rdr.main(["--registry", str(FIX / "registry.json"), "--registry-schema", rdr.REGISTRY_SCHEMA,
                     "--waves", str(FIX / "wave_001.json"), "--analysis-date", DATE,
                     "--out-dir", str(tmp_path / "ats-company-registry.json")]) == 2
    out = tmp_path / "ok"
    assert rdr.main(["--registry", str(FIX / "registry.json"), "--registry-schema", rdr.REGISTRY_SCHEMA,
                     "--waves", str(FIX / "wave_001.json"), "--analysis-date", DATE, "--out-dir", str(out)]) == 0
    assert sorted(f.name for f in out.iterdir()) == sorted(rdr.OUTPUT_FILES)


def test_real_registry_reads_as_fixture_and_schema_must_be_explicit():
    real = json.loads(rdr.REAL_REGISTRY.read_text(encoding="utf-8"))
    p = rdr.build_plan(real, rdr.REGISTRY_SCHEMA, [_load("wave_001.json")], DATE)
    assert p["base_registry_entries"] == len(real) and p["applyable"] is False
    with pytest.raises(rdr.DryRunError):
        rdr.build_plan(real, "unstated", [], DATE)
    with pytest.raises(rdr.DryRunError):
        rdr.build_plan(real, rdr.REGISTRY_SCHEMA, [{**_load("wave_001.json"), "contract_version": "v0"}], DATE)
    with pytest.raises(rdr.DryRunError):
        rdr.build_plan(real, rdr.REGISTRY_SCHEMA, [], DATE, discovery={"contract_version": "other"})
    with pytest.raises(rdr.DryRunError):
        rdr.build_plan([{"id": "x"}], rdr.REGISTRY_SCHEMA, [], DATE)


def test_12_negative_control_counts_docs_tests_are_not_approval():
    p = _plan(approval=_load("approval.mismatched.json"))
    assert p["applyable"] is False
    assert p["approval"]["ignored_fields"] == ["coverage_matrix_counts", "fixture_count", "offline_tests_passed", "preflight_doc"]
    noisy = {"fixture_count": 16000, "coverage_matrix": _load("ats_coverage_matrix.json"),
             "preflight_doc": "docs/proposed/scraper_activation_preflight.md", "offline_tests_passed": True, "verified": True}
    assert _plan(approval=noisy)["applyable"] is False
    with_matrix, without = _plan(), _plan(matrix=None)
    assert with_matrix["summary"]["counts"] == without["summary"]["counts"]
    assert with_matrix["applyable"] is without["applyable"] is False
    assert with_matrix["summary"]["coverage_context"] == {"companies": 16000, "verified_supported_new": 900}


def test_12_ats_host_url_gives_no_company_domain():
    # A Sheet row whose website is a board URL must not make every board on that ATS host one domain.
    assert rdr.norm_domain("https://jobs.ashbyhq.com/acme") is None
    assert rdr.norm_domain("https://boards.greenhouse.io/acme") is None
    assert rdr.norm_domain("https://jobs.lever.co/acme") is None
    assert rdr.norm_domain("https://www.acme.com/careers") == "acme.com"
    w = _wave_with()
    a, b = copy.deepcopy(w["records"][0]), copy.deepcopy(w["records"][0])
    a.update(source_row=901, company_name="Alpha Co", provider="ashby", token="alphaco", board_id="ashby:alphaco",
             original_website_url="https://jobs.ashbyhq.com/alphaco")
    b.update(source_row=902, company_name="Beta Co", provider="ashby", token="betaco", board_id="ashby:betaco",
             original_website_url="https://jobs.ashbyhq.com/betaco")
    p = _plan(waves=[{**w, "records": [a, b]}], registry=[])
    assert not any("domain_conflict" in c["reasons"] for c in p["candidates"])


def test_13_planner_output_without_country_hint_reads_back_as_registry():
    reg = _load("registry.json")
    plan = _plan(approval=None)
    row = {k: v for k, v in reg[0].items() if k != "country_hint"}
    assert rdr.build_plan([row], rdr.REGISTRY_SCHEMA, [_load("wave_001.json")], DATE, approval=None)["base_registry_entries"] == 1
    assert plan["base_registry_entries"] == len(reg)
