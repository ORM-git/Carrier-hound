"""Offline tests for career_page_discovery. Every socket call fails the test; nothing is fetched or written outside tmp."""

import json
import socket
from pathlib import Path

import pytest

from scripts.scraper import career_page_discovery as cpd

FIX = Path(__file__).resolve().parent.parent / "fixtures" / "career_page_discovery"
V = cpd.INPUT_CONTRACT_VERSION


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


@pytest.fixture(scope="module")
def fixture_run():
    return cpd.run(_load("companies.json"), _load("snapshots.json"))


def _rec(result, row):
    return next(r for r in result["report"]["records"] if r["source_row"] == row)


def _company(html, name="Acme", site="https://acme.example", final=None, status=200, row=1):
    c = {"source_row": row, "source_version": "v1", "company_name": name, "website_url": site, "contract_version": V}
    s = {"source_row": row, "original_url": site, "final_url": final or site, "http_status": status,
         "fetched_at": "2026-11-30T10:00:00Z", "content_hash": cpd.content_hash(html), "html": html}
    return c, s


def _one(html, **kw):
    c, s = _company(html, **kw)
    return cpd.discover_company(c, s, cpd.load_synonyms(cpd.DEFAULT_SYNONYMS))


def test_fixture_counts(fixture_run):
    r = fixture_run["report"]
    assert r["counts"] == {"ats_candidate": 2, "custom_career_page": 2, "unsupported": 1, "unknown": 4,
                           "conflicting": 2, "invalid": 2}
    assert r["complete"] and r["requests_made"] == 0 and r["verified"] == 0
    assert {x["verification_status"] for x in r["records"]} == {"unverified"}


@pytest.mark.parametrize("url,ats", [
    ("https://boards.greenhouse.io/acme", "greenhouse"),
    ("https://jobs.lever.co/acme", "lever"),
    ("https://jobs.ashbyhq.com/acme", "ashby"),
    ("https://jobs.smartrecruiters.com/Acme", "smartrecruiters"),
    ("https://acme.wd5.myworkdayjobs.com/External", "workday"),
])
def test_1_explicit_supported_ats_link_is_candidate_with_exact_evidence(url, ats):
    rec = _one(f'<nav><a href="{url}">Open roles</a></nav>')
    assert rec["classification"] == "ats_candidate"
    (cand,) = rec["ats_candidates"]
    assert cand["ats"] == ats and cand["support"] == "supported"
    (ev,) = cand["evidence"]
    assert ev == {"source": "a[href]", "original_href": url, "resolved_url": url, "anchor_text": "Open roles",
                  "context": "nav", "snapshot_hash": rec["snapshot"]["content_hash"]}


def test_2_relative_href_resolves_against_final_url_and_keeps_original(fixture_run):
    rec = _rec(fixture_run, 3)
    assert rec["classification"] == "custom_career_page"
    assert rec["original_website_url"] == "http://boltlabs.example"
    (ev,) = rec["career_pages"][0]["evidence"]
    assert ev["original_href"] == "careers"
    assert ev["resolved_url"] == "https://www.boltlabs.example/en/careers"
    assert ev["match"] == {"by": "url_path", "term": "careers"}
    assert ev["anchor_text"] == "Join the team" and ev["context"] == "header"


def test_3_marketing_links_are_not_career_pages_unless_synonym_matches():
    rec = _one('<a href="/blog">Blog</a><a href="/about">About</a><a href="/blog/careers-at-acme">Read</a>')
    assert rec["classification"] == "unknown" and rec["career_pages"] == []
    syn = cpd.load_synonyms({"version": "test-v2", "terms": ["careers at acme"]})
    c, s = _company('<a href="/blog/careers-at-acme">Read</a>')
    assert cpd.discover_company(c, s, syn)["classification"] == "custom_career_page"
    assert cpd.discover_company(c, s, syn)["synonyms_version"] == "test-v2"


def test_synonym_list_is_versioned_and_validated():
    assert cpd.DEFAULT_SYNONYMS["version"] == "career-synonyms-v1"
    assert cpd.load_synonyms(cpd.DEFAULT_SYNONYMS)["terms"] == sorted(
        ["careers", "career", "jobs", "job openings", "openings", "vacancies", "work with us"])
    for bad in ({}, {"version": "", "terms": ["x"]}, {"version": "v", "terms": []}, {"version": "v", "terms": ["  "]}):
        with pytest.raises(cpd.CareerDiscoveryError):
            cpd.load_synonyms(bad)
    assert cpd.match_career("", "https://a.example/work-with-us", cpd.load_synonyms(cpd.DEFAULT_SYNONYMS))["term"] == "work with us"


def test_4_missing_snapshot_is_unknown_and_never_fetched(fixture_run):
    rec = _rec(fixture_run, 5)
    assert rec["classification"] == "unknown" and "no_snapshot_supplied" in rec["reason"]
    assert rec["snapshot"] is None


@pytest.mark.parametrize("status", [404, 429, 500])
def test_5_error_status_is_unknown_with_supplied_status_not_dead(status):
    rec = _one('<a href="https://boards.greenhouse.io/acme">Careers</a>', status=status)
    assert rec["classification"] == "unknown"
    assert rec["snapshot"]["http_status"] == status
    assert rec["reason"].startswith(f"snapshot_http_{status}") and "not a dead" in rec["reason"]
    assert rec["ats_candidates"] == []


def test_invalid_rows_and_snapshots(fixture_run):
    assert _rec(fixture_run, 12)["classification"] == "invalid"
    assert "content_hash does not match" in _rec(fixture_run, 13)["reason"]
    c, s = _company("<a href='/careers'>Careers</a>")
    s["original_url"] = "https://other.example"
    assert "does not match the company website_url" in cpd.discover_company(c, s, cpd.load_synonyms(cpd.DEFAULT_SYNONYMS))["reason"]


def test_6_conflicting_ats_links_keep_all_evidence(fixture_run):
    rec = _rec(fixture_run, 4)
    assert rec["classification"] == "conflicting"
    assert [a["destination"] for a in rec["ats_candidates"]] == ["greenhouse:cobalt", "lever:cobalt"]
    assert all(a["evidence"] for a in rec["ats_candidates"])
    two_pages = _rec(fixture_run, 11)
    assert two_pages["classification"] == "conflicting" and len(two_pages["career_pages"]) == 2


def test_7_duplicate_links_corroborate_deterministically(fixture_run):
    rec = _rec(fixture_run, 2)
    (cand,) = rec["ats_candidates"]
    assert cand["evidence_count"] == 2
    assert [e["context"] for e in cand["evidence"]] == ["nav", "footer"]  # sorted by resolved_url
    careers = _rec(fixture_run, 11)["career_pages"]
    assert [p["evidence_count"] for p in careers] == [2, 1]  # /careers and /careers/ are one destination
    again = cpd.run(_load("companies.json"), _load("snapshots.json"))
    assert again["report"] == fixture_run["report"]


def test_8_unicode_preserved(fixture_run, tmp_path):
    rec = _rec(fixture_run, 8)
    assert rec["company_name"] == "Größe Möbel GmbH" and rec["original_website_url"] == "https://möbel.example"
    (page,) = rec["career_pages"]
    assert page["destination"] == "https://xn--mbel-5qa.example/karriere"  # IDNA key, so both forms dedupe
    ev = page["evidence"][0]
    assert ev["anchor_text"] == "Karriere & Jobs" and ev["resolved_url"] == "https://möbel.example/karriere"
    de = cpd.run(_load("companies.json"), _load("snapshots.json"), _load("synonyms.de.json"))
    assert _rec(de, 8)["career_pages"][0]["evidence"][0]["match"] == {"by": "anchor_text", "term": "karriere"}
    cpd.write_outputs(fixture_run, tmp_path)
    assert "Größe Möbel GmbH" in (tmp_path / "pipeline_rows.json").read_text(encoding="utf-8")


def test_9_checkpoint_resume_continues_without_repeats(tmp_path):
    comps, snaps = _load("companies.json"), _load("snapshots.json")
    full = cpd.run(comps, snaps, batch_size=4)
    first = cpd.run(comps, snaps, batch_size=4, max_batches=2)
    assert not first["report"]["complete"] and first["checkpoint"]["next_index"] == 8
    ckpt = json.loads(json.dumps(first["checkpoint"]))  # through JSON like the CLI
    rest = cpd.run(comps, snaps, batch_size=4, checkpoint=ckpt)
    rows = [r["source_row"] for r in rest["report"]["records"]]
    assert rows == sorted(set(rows)) and len(rows) == 13
    assert rest["report"] == full["report"]
    assert rest["checkpoint"]["completed_batches"] == full["checkpoint"]["completed_batches"]
    assert len(set(full["checkpoint"]["completed_batches"])) == 4
    with pytest.raises(cpd.CareerDiscoveryError):
        cpd.run(comps[:-1], snaps, batch_size=4, checkpoint=ckpt)
    out = tmp_path / "o"
    assert cpd.main(["--companies", str(FIX / "companies.json"), "--snapshots", str(FIX / "snapshots.json"),
                     "--batch-size", "5", "--max-batches", "1", "--out-dir", str(out)]) == 0
    assert cpd.main(["--companies", str(FIX / "companies.json"), "--snapshots", str(FIX / "snapshots.json"),
                     "--batch-size", "5", "--checkpoint", str(out / "checkpoint.json"), "--out-dir", str(out)]) == 0
    assert json.loads((out / "discovery_report.json").read_text(encoding="utf-8"))["processed"] == 13


def test_10_pipeline_rows_match_933_shape_and_stay_unverified(fixture_run):
    rows = fixture_run["pipeline_rows"]
    assert [r["source_row"] for r in rows] == [2, 3, 8, 9, 10]
    for r in rows:
        assert {"source_row", "source_version", "company_name", "website_url", "known_ats_url"} <= set(r)
        assert isinstance(r["source_row"], int) and r["source_version"] == "export-2026-11-30"
        assert r["verification_status"] == "unverified" and "status" not in r
    assert rows[0]["known_ats_url"] == "https://boards.greenhouse.io/acmerobotics"
    assert rows[0]["website_url"] == rows[0]["original_website_url"] == "https://acme-robotics.example"
    bolt = rows[1]  # custom page: #933 reads the pattern from website_url, so the careers URL goes there
    assert (bolt["website_url"], bolt["known_ats_url"], bolt["original_website_url"]) == (
        "https://www.boltlabs.example/en/careers", "", "http://boltlabs.example")


def test_11_pattern_summary_matches_939_input_without_adapter_flags(fixture_run):
    s = fixture_run["pattern_summary"]
    assert s["groups"] == [{"pattern": "<domain>/<other>", "count": 1, "source_rows": [3]},
                           {"pattern": "<domain>/karriere", "count": 1, "source_rows": [8]},
                           {"pattern": "ats:workable", "count": 1, "source_rows": [10]}]
    assert "adapter" not in json.dumps(s)
    assert cpd.pattern_933("https://careers.acme.example/") == "careers.<domain>/"
    assert cpd.pattern_933("https://acme.example/jobs/123") == "<domain>/jobs"


def test_12_negative_controls_never_create_candidates(fixture_run):
    for row in (7, 14):  # marketing page with image/footer/snippet/linkedin; company named "Careers Inc"
        rec = _rec(fixture_run, row)
        assert rec["classification"] == "unknown" and not rec["ats_candidates"] and not rec["career_pages"]
    fox = _rec(fixture_run, 7)
    assert [r["resolved_url"] for r in fox["rejected"]] == ["https://www.linkedin.com/company/foxtrot/jobs"]
    # company domain alone, a logo, an image alt and plain text name no destination
    rec = _one('<img src="/logo.png" alt="Careers"><p>careers jobs vacancies</p><a href="/x"><img alt="Jobs"></a>',
               name="Jobs Co", site="https://jobs-co.example")
    assert rec["classification"] == "unknown"


def test_out_dir_guard(fixture_run):
    with pytest.raises(cpd.CareerDiscoveryError):
        cpd.write_outputs(fixture_run, cpd.REPO / "data" / "x")
