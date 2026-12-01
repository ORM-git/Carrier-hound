"""Offline tests for the custom connector scale harness and discovery candidates. Every fixture is SYNTHETIC
(corpus.py, and the inline pipeline rows below); nothing touches the network."""

from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest

from scripts.scraper.custom_connector import connector as cc
from scripts.scraper.custom_connector_scale import corpus, discovery, harness

HERE = Path(__file__).resolve().parent


def row_mismatches() -> list[str]:
    """Each site's rows must equal the hand-derived rows: no field the page does not state, none it states missing."""
    bad = []
    for s in corpus.SITES:
        r = harness.run_site(s)
        got = [{k: v for k, v in j["row"].items() if k in cc.FIELD_KEYS} for j in r["jobs"]]
        if r["status"] != s["expect"]["status"] or got != s["expect"]["jobs"]:
            bad.append(f"{s['board']}: got {r['status']} {got}")
    return bad


# ---- harness ---------------------------------------------------------------------------------------------------------

def test_harness_imports_the_991_connector_as_is():
    assert harness.cc is cc and Path(cc.__file__).parent.name == "custom_connector"


def test_corpus_is_synthetic_and_covers_every_family():
    assert corpus.SYNTHETIC
    assert {s["family"] for s in corpus.SITES} == set(corpus.FAMILIES)
    for s in corpus.SITES:
        for url in s["pages"]:
            assert url.split("/")[2].endswith(".example"), url
        if s["profile"]:
            assert "SYNTHETIC" in s["profile"]["note"]


def test_every_site_yields_exactly_the_stated_fields():
    assert row_mismatches() == []


def test_coverage_report_is_regenerated_byte_identical():
    once, twice = harness.render(harness.build_report()), harness.render(harness.build_report())
    assert once == twice
    assert (HERE / "coverage_report.json").read_text(encoding="utf-8") == once, "rerun: python -m scripts.scraper.custom_connector_scale.harness"


def test_report_numbers_are_counted_from_runs():
    rep = harness.build_report()
    assert rep["totals"]["jobsFound"] == sum(len(s["expect"]["jobs"]) for s in corpus.SITES)
    assert rep["totals"]["jobsFound"] == sum(x["jobsFound"] for x in rep["sites"])
    for fam, f in rep["families"].items():
        assert f["sites"] == f["extracted"] + f["unsupported"]
        for k in cc.FIELD_KEYS:
            assert f["fieldsFilled"][k] + f["fieldsAbsent"][k] == f["jobsFound"], (fam, k)


def test_known_limit_is_named_in_the_report():
    limits = [x for x in harness.build_report()["sites"] if x["knownLimit"]]
    assert [x["board"] for x in limits] == ["maple"]


@pytest.mark.parametrize("key,value", [("location", "Remote"), ("currency", "USD"), ("posted_at", "2026-12-01"), ("salary_period", "YEAR")])
def test_mutation_a_fabricated_field_fails(monkeypatch, key, value):
    real = cc.normalize

    def fabricating(profile, raw):
        n = real(profile, raw)
        if n is not None:
            n["row"].setdefault(key, value)
        return n
    monkeypatch.setattr(cc, "normalize", fabricating)
    assert row_mismatches(), f"a default {key}={value!r} was not caught"


# ---- discovery -------------------------------------------------------------------------------------------------------

def company(row, domain, website=None, bucket="custom_or_unknown", name="Co"):
    return {"source_row": row, "company_name": name, "bucket": bucket, "normalized_domain": domain, "normalized_website": website}


PIPELINE = [
    company(2, "acme.example", "https://acme.example/"),
    company(3, "www.globex.example", "https://www.globex.example/about/careers"),
    company(4, "careers.initech.example", "https://careers.initech.example/"),
    company(5, None),
    company(6, "not a host"),
    company(7, "192.168.1.10", "http://192.168.1.10/"),
    company(8, "linkedin.com", "https://www.linkedin.com/company/x"),
    company(9, "www.acme.example", "https://www.acme.example/"),
    company(10, "hooli.example", "https://boards.greenhouse.io/hooli", bucket="supported_candidate"),
]

EXPECTED = {
    "acme.example": [("sitemap", "https://acme.example/robots.txt"), ("sitemap", "https://acme.example/sitemap.xml"),
                     ("sitemap", "https://acme.example/sitemap_index.xml"), ("common_path", "https://acme.example/careers"),
                     ("common_path", "https://acme.example/jobs"), ("common_path", "https://acme.example/join-us"),
                     ("common_path", "https://acme.example/about/careers"), ("common_path", "https://acme.example/company/careers"),
                     ("common_path", "https://acme.example/work-with-us"), ("common_path", "https://acme.example/en/careers"),
                     ("subdomain", "https://careers.acme.example/"), ("subdomain", "https://jobs.acme.example/")],
    "www.globex.example": [("sheet_url", "https://www.globex.example/about/careers"),
                           ("sitemap", "https://www.globex.example/robots.txt"), ("sitemap", "https://www.globex.example/sitemap.xml"),
                           ("sitemap", "https://www.globex.example/sitemap_index.xml"), ("common_path", "https://www.globex.example/careers"),
                           ("common_path", "https://www.globex.example/jobs"), ("common_path", "https://www.globex.example/join-us"),
                           ("common_path", "https://www.globex.example/company/careers"),
                           ("common_path", "https://www.globex.example/work-with-us"), ("common_path", "https://www.globex.example/en/careers"),
                           ("subdomain", "https://careers.globex.example/"), ("subdomain", "https://jobs.globex.example/")],
    "careers.initech.example": [("sheet_url", "https://careers.initech.example/"),
                                ("sitemap", "https://careers.initech.example/robots.txt"),
                                ("sitemap", "https://careers.initech.example/sitemap.xml"),
                                ("sitemap", "https://careers.initech.example/sitemap_index.xml"),
                                ("common_path", "https://careers.initech.example/careers"), ("common_path", "https://careers.initech.example/jobs"),
                                ("common_path", "https://careers.initech.example/join-us"),
                                ("common_path", "https://careers.initech.example/about/careers"),
                                ("common_path", "https://careers.initech.example/company/careers"),
                                ("common_path", "https://careers.initech.example/work-with-us"),
                                ("common_path", "https://careers.initech.example/en/careers"),
                                ("subdomain", "https://jobs.initech.example/")],
}


def test_subdomain_fix_duplicate_guess_cases():
    g = discovery.subdomain_guesses
    assert g("acme.example") == (["careers.acme.example", "jobs.acme.example"], None)
    assert g("www.acme.example") == (["careers.acme.example", "jobs.acme.example"], None)
    assert g("acme.co.in") == (["careers.acme.co.in", "jobs.acme.co.in"], None)          # ccTLD second level is the root
    assert g("careers.acme.example") == (["jobs.acme.example"], "own_careers_host")       # never jobs.careers.acme...
    assert g("jobs.acme.com.br") == (["careers.acme.com.br"], "own_careers_host")
    assert g("app.acme.example") == ([], "host_not_registrable_root")                     # never careers.app.acme...
    assert g("acme.hrplatform.example") == ([], "host_not_registrable_root")              # never the platform's careers.


def test_subdomain_fix_cross_domain_duplicates_are_dropped_and_reranked():
    rows = [company(2, "zeta.example", "https://zeta.example/"),
            company(3, "careers.zeta.example", "https://careers.zeta.example/"),  # a second sheet row on zeta's careers host
            company(4, "app.zeta.example", "https://app.zeta.example/")]
    out = discovery.generate(rows)
    by = {d["domain"]: [c["url"] for c in d["candidates"]] for d in out["domains"]}
    assert [d["domain"] for d in out["domains"]] == ["careers.zeta.example", "zeta.example", "app.zeta.example"]
    assert "https://careers.zeta.example/" in by["careers.zeta.example"]
    assert "https://careers.zeta.example/" not in by["zeta.example"]                       # held by the tier-0 row
    assert "https://jobs.zeta.example/" in by["careers.zeta.example"] and "https://jobs.zeta.example/" not in by["zeta.example"]
    assert not any("careers.app." in u or u.startswith("https://jobs.app.") for u in by["app.zeta.example"])
    assert out["summary"]["crossDomainDuplicatesDropped"] == 2
    assert out["summary"]["domainsWithSubdomainGuessesSuppressed"] == {"own_careers_host": 1, "host_not_registrable_root": 1}
    for d in out["domains"]:
        assert [c["rank"] for c in d["candidates"]] == list(range(len(d["candidates"])))
        assert all(discovery.check_candidate(d, c) is None for c in d["candidates"])
    all_urls = [c["url"] for d in out["domains"] for c in d["candidates"]]
    assert len(all_urls) == len(set(all_urls))


@pytest.mark.parametrize("domain,url", [("app.acme.example", "https://careers.app.acme.example/"),
                                        ("careers.acme.example", "https://jobs.careers.acme.example/"),
                                        ("acme.hrplatform.example", "https://careers.hrplatform.example/")])
def test_guard_rejects_the_old_defective_subdomain_guesses(domain, url):
    assert discovery.check_candidate({"domain": domain}, {"tier": "subdomain", "url": url})


def test_before_after_artifact_is_consistent():
    ba = json.loads((HERE / "discovery_before_after.json").read_text(encoding="utf-8"))
    assert ba["before"]["candidates"] - sum(ba["removed"].values()) + sum(ba["added"].values()) == ba["after"]["candidates"]
    for side in ("before", "after"):
        assert sum(ba[side]["byTier"].values()) == ba[side]["candidates"]
    assert ba["after"]["duplicateUrlsAcrossDomains"] == 0 and ba["guardFailuresAfter"] == 0
    summary = json.loads((HERE / "discovery_summary_sheet.json").read_text(encoding="utf-8"))
    assert summary["candidates"] == ba["after"]["candidates"] and summary["domainsWithCandidates"] == ba["domains"]
    assert summary["inputSha256"] == ba["inputSha256"]


def test_guard_rejects_a_new_candidate_class():
    assert discovery.check_candidate({"domain": "acme.example"}, {"tier": "guessed_ats", "url": "https://jobs.lever.co/acme"})


def test_known_shape_domains_get_the_expected_ranked_candidates():
    out = discovery.generate(PIPELINE)
    got = {d["domain"]: [(c["tier"], c["url"]) for c in d["candidates"]] for d in out["domains"]}
    assert got == EXPECTED
    for d in out["domains"]:
        assert [c["rank"] for c in d["candidates"]] == list(range(len(d["candidates"])))
    assert [d["domain"] for d in out["domains"]] == ["www.globex.example", "careers.initech.example", "acme.example"]  # tier-0 first


def test_malformed_and_other_domains_are_skipped_with_named_reasons():
    out = discovery.generate(PIPELINE)
    assert [(s["source_row"], s["reason"]) for s in out["skipped"]] == [
        (5, "no_domain"), (6, "invalid_host"), (7, "ip_address"), (8, "third_party_host"), (9, "duplicate_domain")]
    s = out["summary"]
    assert (s["inputCustomOrUnknown"], s["domainsWithCandidates"], s["skipped"]) == (8, 3, 5)  # row 10 is not custom_or_unknown
    assert set(s["skippedByReason"]) == set(discovery.SKIP_REASONS)
    assert s["candidates"] == sum(len(v) for v in EXPECTED.values())


def test_every_generated_candidate_passes_the_guard():
    out = discovery.generate(PIPELINE)
    assert [(d["domain"], c["url"], discovery.check_candidate(d, c)) for d in out["domains"] for c in d["candidates"]
            if discovery.check_candidate(d, c)] == []


@pytest.mark.parametrize("url,tier", [("https://acme.example/hiring-now", "common_path"), ("https://acme.example/careers?ref=x", "common_path"),
                                      ("https://acme-careers.example/", "subdomain"), ("http://acme.example/careers", "common_path"),
                                      ("https://other.example/sitemap.xml", "sitemap")])
def test_mutation_an_invented_candidate_url_fails(monkeypatch, url, tier):
    real = discovery.candidates_for
    monkeypatch.setattr(discovery, "candidates_for", lambda c: real(c) + [{"rank": 99, "tier": tier, "url": url}])
    out = discovery.generate(PIPELINE)
    assert any(discovery.check_candidate(d, c) for d in out["domains"] for c in d["candidates"])


def test_mutation_a_new_common_path_changes_the_frozen_list(monkeypatch):
    monkeypatch.setattr(discovery, "CAREER_PATHS", discovery.CAREER_PATHS + ("/vacancies",))
    got = {d["domain"]: [(c["tier"], c["url"]) for c in d["candidates"]] for d in discovery.generate(PIPELINE)["domains"]}
    assert got != EXPECTED


def test_discovery_cli_writes_only_outside_data(tmp_path):
    rep = tmp_path / "pipeline_report.json"
    rep.write_text(json.dumps({"companies": PIPELINE}), encoding="utf-8")
    assert discovery.main(["--report", str(rep), "--out-dir", str(tmp_path / "out")]) == 0
    lines = (tmp_path / "out" / "discovery_candidates.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 3
    assert discovery.main(["--report", str(rep), "--out-dir", str(discovery._FORBIDDEN_OUT[0] / "x")]) == 2
    assert not (discovery._FORBIDDEN_OUT[0] / "x").exists()


def test_sheet_csv_input_skips_prior_ats_finds_and_counts_prior_classes(tmp_path):
    csv_path = tmp_path / "custom_or_unknown.csv"  # SYNTHETIC rows in the owner's export shape
    csv_path.write_text("company_name,url,row_number,ats_classification\n"
                        "Acme,https://acme.example/careers,2,custom_no_ats_detected\n"
                        "Globex,https://globex.example,3,ats_found:ashby\n"
                        "Initech,https://initech.example,4,not_crawled_http_403\n"
                        "Hooli,https://www.hooli.example,5,not_crawled_http_429\n"
                        "Dup,https://hooli.example/,6,custom_no_ats_detected\n", encoding="utf-8")
    out = discovery.generate(discovery.companies_from_sheet_csv(csv_path))
    assert [(s["source_row"], s["reason"]) for s in out["skipped"]] == [(3, "ats_found_previously"), (6, "duplicate_domain")]
    assert [d["domain"] for d in out["domains"]] == ["acme.example", "initech.example", "www.hooli.example"]
    assert out["domains"][0]["candidates"][0] == {"rank": 0, "tier": "sheet_url", "url": "https://acme.example/careers"}
    assert out["summary"]["keptByPriorClassification"] == {"custom_no_ats_detected": 1, "not_crawled_http": 2}
    assert all(not discovery.check_candidate(d, c) for d in out["domains"] for c in d["candidates"])
    bad = tmp_path / "bad.csv"
    bad.write_text("company,website\nA,https://a.example\n", encoding="utf-8")
    with pytest.raises(ValueError, match="lacks columns"):
        discovery.companies_from_sheet_csv(bad)


# ---- negative control ------------------------------------------------------------------------------------------------

# Any network call needs a network module, so the scan bars those imports and every dynamic import or eval.
NET_MODULES = {"socket", "ssl", "http", "urllib.request", "urllib.robotparser", "urllib3", "requests", "httpx", "aiohttp",
               "ftplib", "smtplib", "telnetlib", "asyncio", "subprocess", "webbrowser"}
DYNAMIC = {"__import__", "import_module", "eval", "exec"}


def network_uses(src: str) -> list[str]:
    hits = []
    for n in ast.walk(ast.parse(src)):
        names = [a.name for a in n.names] if isinstance(n, ast.Import) else [n.module or ""] if isinstance(n, ast.ImportFrom) else []
        hits += [f"import {m}" for m in names if m in NET_MODULES or m.split(".")[0] in NET_MODULES]
        if isinstance(n, ast.ImportFrom) and n.module == "urllib":
            hits += [f"import urllib.{a.name}" for a in n.names if f"urllib.{a.name}" in NET_MODULES]
        if isinstance(n, ast.Call):
            f = n.func
            name = f.attr if isinstance(f, ast.Attribute) else f.id if isinstance(f, ast.Name) else ""
            if name in DYNAMIC:
                hits.append(f"call {name}")
    return hits


def test_negative_control_scanner_catches_probes():
    probe = ("import socket\nimport urllib.request\nfrom requests import get\nfrom urllib import request\n"
             "importlib.import_module('httpx')\n__import__('ssl')\n")
    assert len(network_uses(probe)) == 6
    assert network_uses("from urllib.parse import urlsplit\nd = {}.get('k')\n") == []


def test_negative_control_runs_with_sockets_disabled(monkeypatch):
    import socket

    def refuse(*a, **k):
        raise AssertionError("network attempted")
    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    assert harness.build_report()["liveFetch"] is False
    assert discovery.generate(PIPELINE)["summary"]["liveFetch"] is False
    from scripts.scraper.custom_connector_scale import routing
    assert routing.build([{"company_name": "A", "url": "https://a.example", "row_number": "2", "ats_classification": "ats_found:ashby"}],
                         routing.load_routed())["summary"]["live_fetch"] is False


def test_negative_control_no_network_in_new_modules():
    for f in ("corpus.py", "harness.py", "discovery.py", "routing.py", "test_routing.py"):
        assert network_uses((HERE / f).read_text(encoding="utf-8")) == [], f
    # the tests import socket only to disable it (test_negative_control_runs_with_sockets_disabled)
    assert network_uses((HERE / "test_scale.py").read_text(encoding="utf-8")) == ["import socket"]
