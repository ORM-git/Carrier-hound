"""Offline tests for the careers_page pipeline dry run. SYNTHETIC fixtures only (corpus.py + pipeline.EXTRA_SITES)."""

from __future__ import annotations

import copy
import json

import pytest

from scripts.scraper.custom_connector import connector as cc
from scripts.scraper.custom_connector_scale import pipeline, shards
from scripts.scraper.custom_connector_scale.test_scale import network_uses

HERE = pipeline.OUT.parent

FAILURE_BOARDS = {"cedar": "not_found", "grove": "not_found", "iris": "not_found", "larch": "not_found", "oak": "not_found",
                  "nettle": "blocked_by_robots", "maple": "error", "pine": "unreachable"}


def test_per_stage_counts_match_fixture_expectations():
    c = pipeline.run()["counts"]
    assert c["sites_in"] == 16 and c["fetched"] == 15 and c["unreachable"] == 1
    assert (c["extracted"], c["unsupported"]) == (9, 6)
    assert c["rows_extracted"] == sum(len(s["expect"]["jobs"]) for s in pipeline.sites() if s["expect"]["status"] == "extracted") == 13
    assert (c["rows_honest"], c["known_limit_held"], c["sites_failed_honesty"]) == (12, 1, 0)
    assert c["manifest_rows"] == 12 and c["ledger_records"] == 8 == len(FAILURE_BOARDS)
    assert c["ledger_by_outcome"] == {"blocked_by_robots": 1, "error": 1, "not_found": 5, "unreachable": 1}
    assert c["discovery"]["domains_with_candidates"] == 16


def test_failure_shapes_land_in_the_ledger_not_the_manifest():
    r = pipeline.run()
    by_dom = {rec["domain"].removeprefix("jobs.").removesuffix(".example"): rec["outcome"] for rec in r["ledger"]}
    assert by_dom == FAILURE_BOARDS
    assert not {m["board"] for m in r["manifest"]} & set(FAILURE_BOARDS)
    plan = shards.build(sorted({rec["domain"] for rec in r["ledger"]} | {m["domain"] for m in r["manifest"]}), "synthetic")
    for rec in r["ledger"]:                                    # records are valid crawl-ledger-v1 against the plan's shard
        assert shards.validate_record(rec, next(s for s in plan if rec["domain"] in s["domains"])) == []


def test_manifest_rows_are_enabled_false_and_equal_stated_fields():
    r = pipeline.run()
    assert pipeline.validate_manifest(r["manifest"]) == []
    expect = {s["board"]: s["expect"]["jobs"] for s in pipeline.sites()}
    for board in {m["board"] for m in r["manifest"]}:
        assert [{k: m["row"][k] for k in cc.FIELD_KEYS if k in m["row"]} for m in r["manifest"] if m["board"] == board] == expect[board]


def test_determinism_two_runs_identical_and_committed_artifact_current():
    assert pipeline.render(pipeline.run()) == pipeline.render(pipeline.run())
    assert pipeline.main(["--check"]) == 0
    committed = json.loads(pipeline.OUT.read_text(encoding="utf-8"))
    assert committed["synthetic"] is True and committed["live_fetch"] is False and committed["executed"] is False


@pytest.mark.parametrize("mutate,why", [
    (lambda m: m.update(enabled=True), "enabled:true"),
    (lambda m: m["row"].update(country="IN"), "fabricated field"),
    (lambda m: m.update(note="x"), "extra manifest key"),
])
def test_mutation_manifest_fails(mutate, why):
    rows = copy.deepcopy(pipeline.run()["manifest"])
    mutate(rows[0])
    assert pipeline.validate_manifest(rows), why


def test_mutation_fabricating_connector_is_caught_by_honesty(monkeypatch):
    real = cc.normalize

    def padded(profile, raw):
        n = real(profile, raw)
        if n:
            n["row"].setdefault("location", "Unspecified")      # the default #997 removed from the adapters
        return n
    monkeypatch.setattr(cc, "normalize", padded)
    c = pipeline.run()["counts"]
    assert c["sites_failed_honesty"] > 0 and c["manifest_rows"] < 12


def test_no_network_in_changed_modules():
    for f in ("pipeline.py", "test_pipeline.py"):
        assert network_uses((HERE / f).read_text(encoding="utf-8")) == [], f
