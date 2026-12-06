"""Shard coverage (scripts/analysis/shard_coverage.py). Lives here so CI's pytest step runs it. Fixtures are built inline
(synthetic ingest_runs rows), never production evidence."""
import re
from datetime import datetime, timezone
from pathlib import Path

import pytest

from scripts.analysis import shard_coverage as sc

NOW = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)
BOARDS = [
    {"id": "workday-a", "type": "workday", "enabled": True},
    {"id": "gh-a", "type": "greenhouse", "enabled": True},
    {"id": "off", "type": "greenhouse", "enabled": False},
    {"id": "lever-a", "type": "lever", "enabled": True},
    {"id": "keka-a", "type": "keka", "enabled": True},
    {"id": "ashby-a", "type": "Ashby", "enabled": True},
]
ATS = {"greenhouse", "lever", "ashby"}
PLAN = sc.shard_plan(BOARDS, 2, ATS)


def run(shard, finished, counts, total=2, rid=None):
    return {"id": rid or f"r{shard}-{finished}", "finished_at": finished,
            "per_source_counts": {**counts, "coverage": {"cycle_id": "c1", "shard_id": shard, "expected_shards": total}}}


def test_plan_matches_ingest_ts_partition():
    # enabled only, ATS tier first (stable), then idx % shards
    assert PLAN == {0: ["gh-a", "ashby-a", "keka-a"], 1: ["lever-a", "workday-a"]}


def test_all_present():
    r = sc.evaluate(PLAN, [run(0, "2026-12-03T09:00:00Z", {"gh-a": 4, "ashby-a": 0, "keka-a": 2}),
                           run(1, "2026-12-03T10:30:00Z", {"lever-a": 1, "workday-a": 3})], NOW)
    assert r["totals"] == {"present": 2, "stale": 0, "missing": 0}
    s0 = r["shards"][0]
    assert s0["evidence"] == {"boards_expected": 3, "runs_seen": 1, "boards_seen": 3, "jobs_written": 6, "age_hours": 3.0}
    assert s0["missing_boards"] == []


def test_missing_shard_lists_its_boards():
    r = sc.evaluate(PLAN, [run(0, "2026-12-03T09:00:00Z", {"gh-a": 4})], NOW)
    assert r["totals"] == {"present": 1, "stale": 0, "missing": 1}
    s1 = r["shards"][1]
    assert s1["status"] == "missing" and s1["evidence"] == {"boards_expected": 2, "runs_seen": 0}
    assert s1["missing_boards"] == ["lever-a", "workday-a"]
    # present shard still reports boards that did not appear in its latest run
    assert r["shards"][0]["missing_boards"] == ["ashby-a", "keka-a"] and r["shards"][0]["evidence"]["boards_seen"] == 1


def test_stale_uses_latest_run_and_threshold():
    runs = [run(0, "2026-12-02T20:00:00Z", {"gh-a": 1}), run(0, "2026-12-03T03:00:00Z", {"gh-a": 2}),
            run(1, "2026-12-03T11:00:00Z", {"lever-a": 1})]
    r = sc.evaluate(PLAN, runs, NOW)
    s0 = r["shards"][0]
    assert s0["status"] == "stale" and s0["evidence"]["age_hours"] == 9.0 and s0["evidence"]["runs_seen"] == 2
    assert s0["last_finished_at"] == "2026-12-03T03:00:00Z"
    assert sc.evaluate(PLAN, runs, NOW, {"stale_after_hours": 10})["shards"][0]["status"] == "present"


def test_future_wrong_plan_and_unlabelled_runs_are_skipped_not_counted():
    runs = [run(0, "2026-12-03T13:00:00Z", {"gh-a": 1}, rid="future"),
            run(1, "2026-12-03T11:00:00Z", {"lever-a": 1}, total=6, rid="seed"),
            {"id": "bare", "finished_at": "2026-12-03T11:00:00Z", "per_source_counts": {"gh-a": 1}}]
    r = sc.evaluate(PLAN, runs, NOW)
    assert r["totals"]["missing"] == 2
    assert [x["run"] for x in r["skipped"]] == ["future", "seed", "bare"]


def test_coverage_column_is_also_read():
    row = {"id": "x", "finished_at": "2026-12-03T11:00:00Z", "coverage": {"shard_id": 1, "expected_shards": 2},
           "per_source_counts": {"lever-a": 5}}
    assert sc.evaluate(PLAN, [row], NOW)["shards"][1]["status"] == "present"


def test_real_repo_plan_is_read_only_and_complete():
    plan = sc.load_plan()
    total = sc.total_shards((sc.REPO / ".github/workflows/ingest.yml").read_text(encoding="utf-8"))
    assert len(plan) == total
    ids = [b for v in plan.values() for b in v]
    assert len(ids) == len(set(ids)) and max(map(len, plan.values())) - min(map(len, plan.values())) <= 1


def test_wall_clock_is_never_read():
    src = Path(sc.__file__).read_text(encoding="utf-8")
    assert not re.search(r"\b(?:datetime\.now|datetime\.utcnow|time\.time|date\.today)\(", src)


def test_total_shards_must_be_unambiguous():
    with pytest.raises(ValueError):
        sc.total_shards("--total-shards 12\n--total-shards 6")
