"""Offline tests for the custom career-page connector. Fixture pages, robots files and sitemaps are SYNTHETIC and
authored for these tests; nothing touches the network."""

from __future__ import annotations

import ast
import copy
import json
from pathlib import Path

import pytest

from scripts.scraper.custom_connector import connector as cc

HERE = Path(__file__).resolve().parent
FX = HERE / "fixtures"
SCRAPER = HERE.parent
EXPECTED = json.loads((FX / "expected.json").read_text(encoding="utf-8"))


def site(name):
    return cc.load_site_fixture(FX / name)


def run_site(name, extract=cc.extract_site, **over):
    profile, pages, robots, validators = site(name)
    if "profile" in over:
        profile = over["profile"]
    return extract(profile, pages, over.get("robots", robots), validators)


def rows(result):
    return [j["row"] for j in result["jobs"]]


def check_globex(r):
    want = EXPECTED["globex"]
    assert [{k: v for k, v in row.items() if k in want["jobs"][0] or k in want["jobs"][1]} for row in rows(r)] == want["jobs"]
    assert {b["url"]: b["reason"] for b in r["plan"]["blocked"]} == want["blocked"]
    assert all(want["neverRead"] not in json.dumps(row) for row in rows(r))


# 1. strategies, evidence and priority ------------------------------------------------------------------------------

def test_jsonld_extracts_documented_jobs_with_evidence():
    r = run_site("acme")
    want = EXPECTED["acme"]
    assert (r["status"], r["strategyUsed"], r["strategyMatches"]) == (want["status"], want["strategyUsed"], want["strategyMatches"])
    assert [{k: v for k, v in row.items() if k in want["jobs"][0]} for row in rows(r)] == want["jobs"]
    ev = r["jobs"][0]["evidence"]
    assert ev["title"] == {"strategy": "jsonld", "rule": "JobPosting.title", "page": "https://careers.acme.example/jobs"}
    assert ev["salary_min"]["rule"] == "JobPosting.baseSalary.value.minValue" and ev["company"]["strategy"] == "profile"
    assert set(ev) == set(r["jobs"][0]["row"])  # every filled field names the strategy and rule that produced it


def test_priority_order_is_honored_and_html_alone_works():
    r = run_site("acme")
    assert r["strategyMatches"]["html"] == 3 and r["strategyUsed"] == "jsonld" and len(r["jobs"]) == 2  # never merged
    p = copy.deepcopy(site("acme")[0])
    p["strategies"] = ["html"]
    h = run_site("acme", profile=p)
    assert h["strategyUsed"] == "html" and sorted(row["title"] for row in rows(h)) == EXPECTED["acme_html_only"]["titles"]
    assert all(j["evidence"]["title"]["strategy"] == "html" and j["evidence"]["title"]["rule"] == "a.job-title" for j in h["jobs"])


def test_sitemap_strategy():
    r = run_site("globex")
    assert r["strategyUsed"] == "sitemap"
    check_globex(r)
    assert r["sitemapUrlsNotFetched"] == EXPECTED["globex"]["sitemapUrlsNotFetched"]
    assert r["jobs"][0]["evidence"]["posted_at"] == {"strategy": "sitemap", "rule": "meta[name=posted]@content",
                                                     "page": "https://jobs.globex.example/careers/positions/eng-1"}


def test_html_strategy_with_pagination():
    r = run_site("initech")
    want = EXPECTED["initech"]
    assert [row["title"] for row in rows(r)] == want["titles"] and r["report"]["droppedWithoutTitleOrUrl"] == want["dropped"]
    assert [e["url"] for e in r["plan"]["fetch"]] == want["fetch"]


# 2. politeness ----------------------------------------------------------------------------------------------------

def test_robots_disallow_means_no_fetch_and_page_is_never_read():
    r = run_site("globex")
    fetch = [e["url"] for e in r["plan"]["fetch"]]
    assert "https://jobs.globex.example/careers/positions/internal/ops-9" not in fetch
    assert EXPECTED["globex"]["allowedByLongerRule"] in fetch  # Allow: /…/internal/public- is longer than the Disallow
    check_globex(r)


def test_crawl_delay_rate_limit_and_user_agent_in_every_plan():
    for name in ("acme", "globex", "initech", "nomatch"):
        r = run_site(name)
        p = r["plan"]
        assert p["userAgent"] == cc.USER_AGENT and cc.UA_TOKEN in cc.USER_AGENT
        assert all(e["userAgent"] == cc.USER_AGENT for e in p["fetch"])
        assert p["rateLimit"]["perHostMinIntervalSeconds"] >= cc.DEFAULT_MIN_INTERVAL_SECONDS
        gaps = [b["notBeforeOffsetSeconds"] - a["notBeforeOffsetSeconds"] for a, b in zip(p["fetch"], p["fetch"][1:])]
        assert all(g == p["rateLimit"]["perHostMinIntervalSeconds"] for g in gaps)
    ini = run_site("initech")["plan"]
    assert ini["rateLimit"]["perHostMinIntervalSeconds"] == EXPECTED["initech"]["interval"] and ini["robots"]["group"] == "CareerMonkeBot"
    assert run_site("globex")["plan"]["rateLimit"]["perHostMinIntervalSeconds"] == EXPECTED["globex"]["interval"]


def test_robots_status_rules_and_request_cap():
    profile, pages, _, _ = site("globex")
    dead = cc.extract_site(profile, pages, cc.Robots(503))
    assert dead["plan"]["fetch"] == [] and dead["status"] == "unsupported"
    on_origin = [b for b in dead["plan"]["blocked"] if not b["reason"].startswith("off_origin")]
    assert on_origin and all("disallow all" in b["reason"] for b in on_origin)
    for status in (429, 500, 503, None):  # RFC 9309: 429 is treated like a server error, never as "absent"
        assert cc.Robots(status).mode == "disallow_all"
        assert cc.Robots(status).allows("https://jobs.globex.example/careers/")[0] is False
    throttled = cc.extract_site(profile, pages, cc.Robots(429))
    assert throttled["plan"]["fetch"] == [] and throttled["status"] == "unsupported"
    assert all(cc.Robots(c).mode == "allow_all" for c in (400, 401, 403, 404, 410))
    absent = cc.extract_site(profile, pages, cc.Robots(404))
    assert "https://jobs.globex.example/careers/positions/internal/ops-9" in [e["url"] for e in absent["plan"]["fetch"]]
    p = copy.deepcopy(profile)
    p["politeness"] = {"maxRequestsPerRun": 2}
    capped = cc.extract_site(p, pages, site("globex")[2])
    assert len(capped["plan"]["fetch"]) == 2 and capped["plan"]["deferred"]
    assert cc.Robots(200, "User-agent: *\nDisallow: /*.pdf$\n").allows("https://x.example/a/b.pdf")[0] is False
    assert cc.Robots(200, "User-agent: *\nDisallow: /*.pdf$\n").allows("https://x.example/a/b.pdf?x=1")[0] is True


def test_conditional_get_only_when_declared_and_validator_supplied():
    acme = run_site("acme")["plan"]["fetch"][0]
    assert acme["conditional"] == EXPECTED["acme"]["conditional"]
    p = copy.deepcopy(site("acme")[0])
    p["conditionalGet"] = "none"
    assert run_site("acme", profile=p)["plan"]["fetch"][0]["conditional"] is None
    assert run_site("globex")["plan"]["fetch"][0]["conditional"] is None


@pytest.mark.parametrize("mutate", [
    lambda p: p.update(politeness={"minIntervalSeconds": 1}),
    lambda p: p.update(politeness={"maxRequestsPerRun": 500}),
    lambda p: p.update(politeness={"ignoreRobots": True}),
    lambda p: p.update(ignoreRobots=True),
    lambda p: p.update(strategies=["html", "jsonld"]),  # reordering is refused
    lambda p: p.update(origin="http://careers.acme.example"),
    lambda p: p.update(board="Acme"),
    lambda p: p.update(contractVersion="custom-connector-v0"),
    lambda p: p.update(startUrls=["https://evil.example/jobs"]),
])
def test_profile_may_only_be_stricter(mutate):
    p = copy.deepcopy(site("acme")[0])
    mutate(p)
    with pytest.raises(cc.ProfileError):
        cc.check_profile(p)


def test_sitemap_with_doctype_or_entity_is_refused():
    p = site("globex")[0]
    with pytest.raises(cc.ProfileError):
        cc.sitemap_job_urls(p, '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><urlset></urlset>')


# 3. unsupported, never guessed -------------------------------------------------------------------------------------

def test_unknown_site_and_no_match_are_unsupported_with_reasons():
    for name in ("unknown", "nomatch"):
        r = run_site(name)
        assert (r["status"], r["reason"]) == (EXPECTED[name]["status"], EXPECTED[name]["reason"]) and r["jobs"] == []


# 4. absent fields stay absent --------------------------------------------------------------------------------------

def test_missing_fields_are_left_out_and_keys_match_the_engine_shape():
    acme = rows(run_site("acme"))
    for k in EXPECTED["acme"]["absentKeysOnSecondJob"]:
        assert k not in acme[1]
    office = next(row for row in rows(run_site("initech")) if row["title"] == EXPECTED["initech"]["noLocation"])
    assert "location" not in office and "salary_min" not in office
    from scripts.scraper import fetchers  # read-only: only to compare key names with the engine's row builder
    # The engine's shape is conditional on one thing: a row whose body was fetched carries description, skills and
    # top_keywords, and a row whose body was not carries none of the three (24 Dec 2026 - writing an empty body erased
    # the stored one). The connector always names the column, so it is compared against the described shape, and the
    # no-body shape is pinned by scripts/scraper/test_description_erasure.py.
    engine_keys = set(fetchers.build_normalized_job(seed={"name": "X", "slug": "x"}, source="s", source_type="t", source_job_id="1",
                                                    title="T", location="L", apply_url="https://x.example/1",
                                                    description_raw="A body this posting carries."))
    assert set(cc.ROW_KEYS) <= engine_keys
    for name in ("acme", "globex", "initech"):
        for row in rows(run_site(name)):
            assert set(row) <= set(cc.ROW_KEYS) and row["source"] == "custom" and row["source_id"] == f"custom:{name}"


# 5. flag off -------------------------------------------------------------------------------------------------------

def test_flag_off_is_inert_and_nothing_wires_the_connector():
    profile, pages, robots, _ = site("acme")
    for env in ({}, {cc.FLAG: "false"}, {cc.FLAG: ""}, {cc.FLAG: "1"}):
        assert cc.run(profile, pages, robots, env=env) == {"contractVersion": cc.CONTRACT_VERSION, "status": "inert",
                                                           "reason": f"{cc.FLAG} is not 'true'", "jobs": []}
    assert cc.run(profile, pages, robots, env={cc.FLAG: "true"})["status"] == "extracted"
    for py in SCRAPER.glob("*.py"):
        if py.name.startswith("test_"):
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", None) or ""]
                assert not any("custom_connector" in n for n in names), py.name


# 6. negative controls ----------------------------------------------------------------------------------------------

def test_no_ai_and_no_network_in_the_connector():
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_"):
            continue
        src = py.read_text(encoding="utf-8")
        tree = ast.parse(src)
        mods = {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
        mods |= {n.module or "" for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        for m in mods:
            low = m.lower()
            assert not any(b in low for b in ("openai", "anthropic", "llm", "langchain", "transformers")), m
            assert low.split(".")[0] not in ("httpx", "requests", "aiohttp", "socket", "http") and low != "urllib.request", m
        for word in ("urlopen", "httpx", "requests.", "socket.", "aiohttp", ".AsyncClient", "fetch_"):
            assert word not in src, (py.name, word)
    flags = [n.args[0].value for n in ast.walk(ast.parse((HERE / "connector.py").read_text(encoding="utf-8")))
             if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add_argument" and n.args and isinstance(n.args[0], ast.Constant)]
    assert not any("apply" in f or "live" in f for f in flags)
    assert all(r.get("liveFetch") is False for r in (run_site(n) for n in ("acme", "globex", "initech", "nomatch", "unknown")))


# 7. mutation -------------------------------------------------------------------------------------------------------

def test_mutation_skipping_robots_fails():
    src = (HERE / "connector.py").read_text(encoding="utf-8")
    old = "allowed, rule = robots.allows(url)  # rule: robots"
    assert src.count(old) == 1
    ns = {"__name__": "connector_mutant", "__file__": str(HERE / "connector.py")}
    exec(compile(src.replace(old, 'allowed, rule = True, "mutated"'), "mutant", "exec"), ns)
    with pytest.raises(AssertionError):
        check_globex(run_site("globex", extract=ns["extract_site"]))


def test_cli_report(tmp_path, capsys):
    out = tmp_path / "r.json"
    assert cc.main([*sum((["--site-dir", str(FX / n)] for n in ("acme", "unknown")), []), "--out", str(out)]) == 0
    text = capsys.readouterr().out
    assert "strategy used: jsonld" in text and "jobs found: 2" in text and "unsupported" in text
    assert len(json.loads(out.read_text(encoding="utf-8"))) == 2
