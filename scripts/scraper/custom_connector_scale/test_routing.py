"""Offline tests for the DRAFT ATS routing manifests. Rows and pages below are SYNTHETIC; the committed manifests are
checked structurally (the owner's export is not in the repo). Nothing touches the network."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from scripts.scraper import ats_discovery
from scripts.scraper.custom_connector_scale import routing

HERE = Path(__file__).resolve().parent
COMMITTED = HERE / "routing"


def row(n, name, url, cls):
    return {"company_name": name, "url": url, "row_number": str(n), "ats_classification": cls}


ROWS = [row(2, "Acme", "https://acme.example/careers", "ats_found:ashby"),
        row(3, "Globex", "https://globex.example", "ats_found:greenhouse"),
        row(4, "Initech (Lever)", "https://initech.example/jobs", "ats_found:lever"),
        row(5, "Umbrella", "https://umbrella.example/careers", "ats_found:smartrecruiters"),
        row(6, "Hooli", "https://hooli.example", "ats_found:ashby"),              # already routed below
        row(7, "Wayne", "https://wayne.example", "ats_found:workday"),
        row(8, "Stark", "https://stark.example", "ats_found:keka(unsupported)"),
        row(9, "Oscorp", "https://oscorp.example", "ats_found:greenhouse(unsupported)"),
        row(10, "Plain", "https://plain.example", "custom_no_ats_detected")]
ROUTED = {routing._key("Hooli (Ashby)", "ashby"): "data/ats-company-registry.json#ashby-hooli"}
SRC = {int(r["row_number"]): r for r in ROWS}


def built():
    return routing.build(ROWS, ROUTED, "sha")


def test_every_supported_row_lands_in_exactly_one_manifest_or_a_named_exclusion():
    res = built()
    placed = [(e["source_row"], v) for v, m in res["manifests"].items() for e in m["entries"]]
    placed += [(a["source_row"], "already_routed") for a in res["summary"]["already_routed"]]
    assert sorted(placed) == [(2, "ashby"), (3, "greenhouse"), (4, "lever"), (5, "smartrecruiters"), (6, "already_routed")]
    s = res["summary"]
    assert s["supported_rows"] == 5 == sum(s["manifest_counts"].values()) + s["excluded"]["already_routed"]
    assert s["out_of_scope"]["workday"]["count"] == 1
    assert s["out_of_scope"]["unsupported"]["by_vendor"] == {"greenhouse": 1, "keka": 1}
    assert res["summary"]["already_routed"][0]["matched"] == "data/ats-company-registry.json#ashby-hooli"


def test_built_entries_are_unresolved_drafts_with_verbatim_source_fields():
    for v, m in built()["manifests"].items():
        assert routing.validate(m, SRC) == []
        for e in m["entries"]:
            assert e["enabled"] is False and e["status"] == "unresolved" and e["target"] is None
            assert (e["company_name"], e["stated_url"]) == (SRC[e["source_row"]]["company_name"], SRC[e["source_row"]]["url"])


@pytest.mark.parametrize("mutate,why", [
    (lambda e: e.update(enabled=True), "enabled:true"),
    (lambda e: e.update(enabled="false"), "enabled as a string"),
    (lambda e: e.update(company_name="Acme Inc"), "invented company name"),
    (lambda e: e.update(stated_url="https://acme.example/jobs"), "invented URL"),
    (lambda e: e.update(country="IN"), "invented extra field"),
    (lambda e: e.update(target="acme"), "a target guessed without discovery"),
])
def test_mutation_invented_fields_or_enabled_fail_validation(mutate, why):
    m = copy.deepcopy(built()["manifests"]["ashby"])
    mutate(m["entries"][0])
    assert routing.validate(m, SRC), why


def page(n, html, status=200):
    return {"source_row": n, "final_url": f"https://p{n}.example/careers", "http_status": status, "redirect_chain": [], "html": html}


def test_resolve_takes_the_token_only_from_discovery_of_the_same_vendor():
    disc = ats_discovery.discover([page(2, '<a href="https://jobs.ashbyhq.com/acme">Jobs</a>'),
                                   page(3, '<a href="https://jobs.lever.co/globex">Jobs</a>'),   # export said greenhouse
                                   page(4, "<p>no links</p>"),
                                   page(5, "", status=403)])
    res = built()["manifests"]
    a = routing.resolve(res["ashby"], disc)["entries"][0]
    assert (a["status"], a["target"], a["board_key"], a["enabled"]) == ("resolved_unverified", "acme", "ashby:acme", False)
    assert a["planner_entry"] == {"id": "ashby-acme", "name": "Acme", "type": "ashby", "target": "acme", "enabled": False}
    assert a["token_evidence"] == ["https://jobs.ashbyhq.com/acme"]
    assert routing.validate(routing.resolve(res["ashby"], disc), SRC) == []
    g = routing.resolve(res["greenhouse"], disc)["entries"][0]
    assert g["status"] == "unresolved" and g["reason"].startswith("vendor_mismatch: page links lever:globex")
    assert routing.resolve(res["lever"], disc)["entries"][0]["reason"].startswith("missing_token: discovery none")
    assert routing.resolve(res["smartrecruiters"], disc)["entries"][0]["reason"].startswith("missing_token: discovery blocked")
    assert routing.resolve(res["ashby"], {"results": []})["entries"][0]["reason"] == "missing_token: no discovery result for this row"


def test_committed_manifests_validate_and_account_for_all_642_rows():
    summary = json.loads((COMMITTED / "routing_summary.json").read_text(encoding="utf-8"))
    rows = []
    for v in routing.VENDORS:
        m = json.loads((COMMITTED / f"{v}.json").read_text(encoding="utf-8"))
        assert routing.validate(m) == [], v
        assert m["count"] == summary["manifest_counts"][v] and m["input_sha256"] == summary["input_sha256"]
        assert all(e["enabled"] is False and e["status"] == "unresolved" for e in m["entries"])
        rows += [e["source_row"] for e in m["entries"]]
    rows += [a["source_row"] for a in summary["already_routed"]]
    assert len(rows) == len(set(rows)) == summary["supported_rows"] == 642
    assert summary["out_of_scope"]["workday"]["count"] == 132
    assert summary["out_of_scope"]["unsupported"]["count"] == sum(summary["out_of_scope"]["unsupported"]["by_vendor"].values()) == 307


@pytest.mark.parametrize("sub", ["data", "scripts/config", ".github"])
def test_cli_refuses_to_write_into_registry_config_or_workflows(tmp_path, sub):
    csv_path = tmp_path / "x.csv"
    csv_path.write_text("company_name,url,row_number,ats_classification\nA,https://a.example,2,ats_found:ashby\n", encoding="utf-8")
    target = routing.REPO / sub / "routing_draft_test"
    assert routing.main(["build", "--sheet-csv", str(csv_path), "--out-dir", str(target)]) == 2
    assert not target.exists()
