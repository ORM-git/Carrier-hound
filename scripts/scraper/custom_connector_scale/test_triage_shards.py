"""Offline tests for the unsupported-vendor triage and the crawl shard plan. Synthetic rows/domains plus structural checks
on the committed artifacts (the owner's export is not in the repo). Nothing touches the network."""

from __future__ import annotations

import copy
import json
import random
from pathlib import Path

import pytest

from scripts.scraper.custom_connector_scale import routing, shards, triage
from scripts.scraper.custom_connector_scale.test_scale import network_uses

HERE = Path(__file__).resolve().parent
UNSUP = HERE / "routing" / "unsupported"
SHARDS = HERE / "crawl_shards"


def row(n, name, url, cls):
    return {"company_name": name, "url": url, "row_number": str(n), "ats_classification": cls}


ROWS = [row(2, "Acme", "https://acme.example/jobs", "ats_found:recruitee(unsupported)"),
        row(3, "Globex", "https://globex.example", "ats_found:personio(unsupported)"),
        row(4, "Hooli", "https://hooli.example", "ats_found:personio(unsupported)"),        # already routed below
        row(5, "Initech", "https://initech.example", "ats_found:breezy(unsupported)"),
        row(6, "Umbrella", "https://umbrella.example", "ats_found:teamtailor(unsupported)"),
        row(7, "Stark", "https://stark.example", "ats_found:keka(unsupported)"),
        row(8, "Wayne", "https://wayne.example", "ats_found:zoho_recruit(unsupported)"),
        row(9, "Oscorp", "https://oscorp.example", "ats_found:freshteam(unsupported)"),
        row(10, "Cyberdyne", "https://cyberdyne.example", "ats_found:gem(unsupported)"),
        row(11, "Tyrell", "https://tyrell.example", "ats_found:ashby"),                     # supported: not this lane
        row(12, "Plain", "https://plain.example", "custom_no_ats_detected"),
        row(13, "Soylent", "https://soylent.example/careers", "ats_found:bamboohr(unsupported)")]
ROUTED = {routing._key("Hooli", "personio"): "scripts/config/companies-scheduled.json#personio-hooli"}
SRC = {int(r["row_number"]): r for r in ROWS}


def built():
    return triage.build(ROWS, ROUTED, "sha")


# ---- part 1: triage ----------------------------------------------------------------------------------------------------

def test_unsupported_rows_partition_exactly():
    res = built()
    s = res["summary"]
    placed = sorted([e["source_row"] for m in res["manifests"].values() for e in m["entries"]]
                    + [a["source_row"] for a in s["already_routed"]] + [x["source_row"] for x in s["excluded_rows"]])
    assert placed == [2, 3, 4, 5, 6, 7, 8, 9, 10, 13]               # every unsupported row once; 11 and 12 not touched
    assert s["unsupported_rows"] == 10 == sum(s["partition"].values()) == sum(v["count"] for v in s["by_vendor"].values())
    assert s["partition"] == {"manifest_routed": 6, "already_routed": 1, "excluded": 3}
    assert {v: d["blocker"] for v, d in s["by_vendor"].items() if d["disposition"] == "excluded"} == {
        "breezy": "sample_blocked", "teamtailor": "sample_blocked", "freshteam": "go_ahead_gated"}
    for v in ("bamboohr", "keka", "zoho_recruit", "gem"):
        assert s["by_vendor"][v]["why"] == triage.VENDOR_NOTES[v] and s["by_vendor"][v]["disposition"] == "manifest_routed"


def test_routed_entries_are_unresolved_enabled_false_and_valid():
    for v, m in built()["manifests"].items():
        assert triage.validate(m, SRC) == [], v
        assert all(e["enabled"] is False and e["target"] is None and e["status"] == "unresolved" for e in m["entries"])


@pytest.mark.parametrize("mutate,why", [
    (lambda e: e.update(enabled=True), "enabled:true"),
    (lambda e: e.update(enabled=0), "enabled falsy but not False"),
    (lambda e: e.update(company_name="Acme GmbH"), "invented company name"),
    (lambda e: e.update(stated_url="https://acme.example/careers"), "invented URL"),
    (lambda e: e.update(target="acme"), "guessed token"),
    (lambda e: e.update(ats_evidence="ats_classification=ats_found:recruitee (owner export, earlier crawl)"), "tag rewritten"),
    (lambda e: e.update(country="DE"), "invented extra field"),
])
def test_mutation_triage_manifest_fails(mutate, why):
    m = copy.deepcopy(built()["manifests"]["recruitee"])
    mutate(m["entries"][0])
    assert triage.validate(m, SRC), why


@pytest.mark.parametrize("vendor", ["bamboohr", "keka", "zoho_recruit", "gem"])
@pytest.mark.parametrize("mutate,why", [
    (lambda e: e.update(enabled=True), "enabled:true"),
    (lambda e: e.update(stated_url=e["stated_url"] + "/jobs"), "fabricated URL"),
    (lambda e: e.update(target="guessed-token"), "guessed board token"),
    (lambda e: e.update(salary_currency="USD"), "fabricated extra field"),
    (lambda e: e.update(vendor="recruitee"), "vendor swapped"),
])
def test_mutation_new_vendor_manifest_fails(vendor, mutate, why):
    m = copy.deepcopy(built()["manifests"][vendor])
    assert triage.validate(m, SRC) == [] and m["count"] == 1
    mutate(m["entries"][0])
    assert triage.validate(m, SRC), why


def test_new_vendors_do_not_touch_recruitee_or_personio():
    new = ("bamboohr", "keka", "zoho_recruit", "gem")
    without = triage.build([r for r in ROWS if not any(f"ats_found:{v}(" in r["ats_classification"] for v in new)],
                           ROUTED, "sha")["manifests"]
    with_b = built()["manifests"]
    assert {v: with_b[v] for v in ("recruitee", "personio")} == {v: without[v] for v in ("recruitee", "personio")}


def test_committed_triage_accounts_for_all_307_and_matches_routing_summary():
    s = json.loads((UNSUP / "triage_summary.json").read_text(encoding="utf-8"))
    upstream = json.loads((HERE / "routing" / "routing_summary.json").read_text(encoding="utf-8"))["out_of_scope"]["unsupported"]
    assert s["input_sha256"] == json.loads((HERE / "routing" / "routing_summary.json").read_text(encoding="utf-8"))["input_sha256"]
    assert s["unsupported_rows"] == upstream["count"] == 307 == sum(s["partition"].values())
    assert {v: d["count"] for v, d in s["by_vendor"].items()} == upstream["by_vendor"]
    rows = [x["source_row"] for x in s["excluded_rows"]] + [a["source_row"] for a in s["already_routed"]]
    for v in triage.ROUTED_VENDORS:
        m = json.loads((UNSUP / f"{v}.json").read_text(encoding="utf-8"))
        assert triage.validate(m) == [] and m["input_sha256"] == s["input_sha256"]
        assert m["count"] == s["by_vendor"][v]["manifest"]
        rows += [e["source_row"] for e in m["entries"]]
    assert len(rows) == len(set(rows)) == 307
    for x in s["excluded_rows"]:
        assert x["blocker"] == triage.blocker(x["vendor"])[0] == s["by_vendor"][x["vendor"]]["blocker"]
    named = {v: s["by_vendor"][v]["blocker"] for v in ("breezy", "teamtailor", "freshteam", "jazzhr", "rippling", "oracle",
                                                         "eightfold", "workable")}
    assert named == {"breezy": "sample_blocked", "teamtailor": "sample_blocked", "freshteam": "go_ahead_gated",
                     "jazzhr": "pending_adapter", "rippling": "pending_adapter", "oracle": "pending_adapter",
                     "eightfold": "pending_adapter", "workable": "validator_banned"}
    assert s["partition"] == {"manifest_routed": 176, "already_routed": 0, "excluded": 131}
    for v, n in (("bamboohr", 34), ("keka", 70), ("zoho_recruit", 36), ("gem", 23)):
        b = json.loads((UNSUP / f"{v}.json").read_text(encoding="utf-8"))
        assert b["count"] == n == s["by_vendor"][v]["count"] and b["input_sha256"] == s["input_sha256"], v
        assert all(e["enabled"] is False and e["target"] is None and e["planner_entry"] is None for e in b["entries"]), v


# ---- part 2: shards ----------------------------------------------------------------------------------------------------

DOMAINS = [f"d{i}.example" for i in range(237)]


def test_shards_are_deterministic_and_cover_each_domain_once():
    a = shards.build(DOMAINS, "sha")
    shuffled = DOMAINS[:]
    random.Random(7).shuffle(shuffled)
    assert shards.build(shuffled, "sha") == a                       # input order does not matter
    flat = [d for s in a for d in s["domains"]]
    assert sorted(flat) == sorted(DOMAINS) and len(flat) == len(set(flat))
    assert [s["count"] for s in a] == [50, 50, 50, 50, 37]
    assert shards.validate(a, DOMAINS) == []
    with pytest.raises(ValueError):
        shards.build(DOMAINS + ["d0.example"])


def test_waves_follow_the_live_run_plan():
    assert [shards.wave_of(i) for i in (0, 1, 2, 21, 22, 61, 62)] == [
        "pilot", "pilot", "wave_1", "wave_1", "wave_2", "wave_2", "wave_3"]


@pytest.mark.parametrize("mutate,why", [
    (lambda s: s[0].update(enabled=True), "enabled:true"),
    (lambda s: s[1].update(priority=1), "invented field"),
    (lambda s: (s[0]["domains"].__setitem__(0, "invented.example")), "fabricated domain"),
    (lambda s: (s[0]["domains"].reverse()), "non-deterministic order"),
    (lambda s: (s[0]["domains"].append(s[1]["domains"].pop())), "domain moved to another shard"),
])
def test_mutation_shards_fail(mutate, why):
    s = copy.deepcopy(shards.build(DOMAINS, "sha"))
    mutate(s)
    for x in s:
        x["count"] = len(x["domains"])
    assert shards.validate(s, DOMAINS), why


def rec(shard, domain, outcome, attempt=1):
    return {"ledger": shards.LEDGER_VERSION, "input_sha256": "sha", "shard": shard["shard"], "domain": domain, "attempt": attempt,
            "outcome": outcome, "retryable": shards.OUTCOMES[outcome], "last_url": f"https://{domain}/careers",
            "http_status": None, "detail": None, "at": "2026-12-01T00:00:00Z"}


def test_resume_skips_recorded_work_and_retry_replays_only_failures():
    s = shards.build(DOMAINS, "sha")[0]
    d = s["domains"]
    ledger = [rec(s, d[0], "found"), rec(s, d[1], "not_found"), rec(s, d[2], "blocked_by_robots"),
              rec(s, d[3], "deferred"), rec(s, d[4], "unreachable"), rec(s, d[5], "error"),
              rec(s, d[6], "unreachable"), rec(s, d[6], "found", attempt=2),        # retried and recovered: latest wins
              rec(s, d[7], "error", attempt=shards.MAX_ATTEMPTS)]                   # gave up
    assert shards.pending(s, ledger) == d[8:]
    assert shards.pending(s, []) == d
    assert shards.retry(s, ledger) == [d[3], d[4], d[5]]
    assert shards.retry(s, []) == []


@pytest.mark.parametrize("mutate", [
    lambda r: r.update(retryable=False),            # a retryable outcome marked final
    lambda r: r.update(outcome="maybe"),
    lambda r: r.update(domain="elsewhere.example"),
    lambda r: r.update(attempt=0),
    lambda r: r.update(extra=1),
])
def test_bad_ledger_record_is_refused_not_guessed(mutate):
    s = shards.build(DOMAINS, "sha")[0]
    r = rec(s, s["domains"][0], "deferred")
    mutate(r)
    with pytest.raises(ValueError):
        shards.pending(s, [r])


def test_committed_shards_cover_12923_domains_in_assignment_order():
    plan = json.loads((SHARDS / "shard_plan.json").read_text(encoding="utf-8"))
    committed = shards.read_jsonl(SHARDS / "shards.jsonl")
    flat = [d for s in committed for d in s["domains"]]
    assert len(flat) == len(set(flat)) == plan["domains"] == 12923
    assert len(committed) == plan["shard_count"] == 259 and committed[-1]["count"] == plan["last_shard_size"] == 23
    assert shards.validate(committed, flat) == []                   # equals a fresh build from the same domains
    assert shards.digest(committed) == plan["domains_digest"]
    assert all(s["input_sha256"] == plan["input_sha256"] for s in committed)
    assert sum(w["domains"] for w in plan["waves"].values()) == 12923
    assert plan["live_fetch"] is False and plan["executed"] is False


@pytest.mark.parametrize("mod", ["triage", "shards"])
def test_cli_refuses_registry_config_and_workflows(tmp_path, mod):
    csv_path = tmp_path / "x.csv"
    csv_path.write_text("company_name,url,row_number,ats_classification\nA,https://a.example,2,ats_found:keka(unsupported)\n",
                        encoding="utf-8")
    m = triage if mod == "triage" else shards
    for sub in ("data", "scripts/config", ".github"):
        target = routing.REPO / sub / "draft_test_out"
        assert m.main(["build", "--sheet-csv", str(csv_path), "--out-dir", str(target)]) == 2
        assert not target.exists()


# ---- negative control --------------------------------------------------------------------------------------------------

def test_no_network_in_changed_modules():
    for f in ("triage.py", "shards.py", "test_triage_shards.py"):
        assert network_uses((HERE / f).read_text(encoding="utf-8")) == [], f
