"""Row 81: adaptive cadence wiring (flag ADAPTIVE_CADENCE, default OFF).

Stub labels: real httpx MockTransport through the real fetchers and run_master_ingestion; FakeWriter and the Supabase
stub come from test_conditional_caller. Not a database test.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from scripts.scraper import adaptive_cadence as ac
from scripts.scraper import cadence_policy_simulator as policy
from scripts.scraper import rate_limiter, run_ingestion
from scripts.scraper.test_conditional_caller import ENV, SEEDS, CallerBase, FakeWriter

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
FLOORS = {"greenhouse": 240, "lever": 240, "ashby": 240}


def iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------- pure parts ----------

@pytest.mark.parametrize("raw,mode", [(None, "off"), ("", "off"), ("OFF", "off"), ("yes", "off"), ("1", "off"),
                                      ("dry_run", "dry_run"), (" On ", "on")])
def test_mode_defaults_off_and_unknown_never_enables(raw, mode):
    assert ac.mode_from_env({} if raw is None else {"ADAPTIVE_CADENCE": raw}) == mode


def test_repo_floors_are_at_least_the_cron_period_and_only_conditional_providers():
    floors = ac.load_floors()
    assert floors == FLOORS  # python-ingest cron runs every 4h; never fetch more often than that
    assert all(policy.FLOOR_MINUTES <= m <= policy.CAP_MINUTES for m in floors.values())


def test_floor_below_policy_floor_is_refused(tmp_path):
    p = tmp_path / "f.json"
    p.write_text(json.dumps({"configVersion": "x", "sources": {"greenhouse": {"intervalMinutes": 30}}}))
    with pytest.raises(policy.CadenceConfigError):
        ac.load_floors(p)


def test_cap_stays_below_stale_expiry_window():
    assert policy.CAP_MINUTES < run_ingestion.run_master_ingestion.__kwdefaults__["expire_stale_hours"] * 60


def test_due_tolerates_cron_jitter_at_floor_and_waits_at_double():
    at_floor = {"interval": 240, "lastAttemptAt": iso(NOW - timedelta(minutes=200))}
    doubled = {"interval": 480, "lastAttemptAt": iso(NOW - timedelta(minutes=240))}
    assert ac.is_due(at_floor, 240, NOW)  # a 4h cron that started 40 min late last time still fetches
    assert not ac.is_due(doubled, 240, NOW)
    assert ac.is_due({**doubled, "lastAttemptAt": iso(NOW - timedelta(minutes=470))}, 240, NOW)
    assert ac.is_due(None, 240, NOW) and ac.is_due({"lastAttemptAt": "garbage"}, 240, NOW)
    assert ac.is_due({"interval": 10, "lastAttemptAt": iso(NOW - timedelta(minutes=120))}, 240, NOW)  # never below floor


def _plan():
    return run_ingestion.plan_sources(SEEDS)


def test_plan_on_skips_only_not_due_layer1_boards_with_a_floor():
    boards = {"greenhouse:acme": {"interval": 480, "lastAttemptAt": iso(NOW - timedelta(hours=1))},
              "arbeitnow": {"interval": 1440, "lastAttemptAt": iso(NOW)}}  # no floor: never skipped
    run, not_due = ac.plan(_plan(), "on", FLOORS, boards, NOW)
    assert [d["source"] for d in not_due] == ["greenhouse:acme"]
    assert [p["id"] for p in run] == [p["id"] for p in _plan() if p["id"] != "greenhouse:acme"]


def test_plan_dry_run_keeps_every_board_and_lists_would_skip():
    boards = {"greenhouse:acme": {"interval": 480, "lastAttemptAt": iso(NOW - timedelta(hours=1))}}
    sel = _plan()
    run, not_due = ac.plan(sel, "dry_run", FLOORS, boards, NOW)
    assert run is sel and [d["source"] for d in not_due] == ["greenhouse:acme"]


def test_plan_never_adds_boards():
    sel = [p for p in _plan() if p["type"] == "lever"]
    run, _ = ac.plan(sel, "on", FLOORS, {}, NOW)
    assert run == sel


def _feed(boards, board, provider, seen_counts, start=NOW):
    out = None
    for i, n in enumerate(seen_counts):
        out = ac.record(boards, board, provider, 240, start + timedelta(hours=4 * i), ok=True, seen=n)
    return out


def test_record_stable_greenhouse_doubles_after_n_complete_and_respects_cap():
    boards: dict = {}
    d = _feed(boards, "greenhouse:acme", "greenhouse", [5] * policy.MIN_COMPLETE_HISTORY)
    assert d["action"] == "decrease_cadence" and boards["greenhouse:acme"]["interval"] == 480
    for _ in range(10):
        _feed(boards, "greenhouse:acme", "greenhouse", [5])
    assert boards["greenhouse:acme"]["interval"] <= policy.CAP_MINUTES


def test_record_short_history_holds_at_floor():
    boards: dict = {}
    d = _feed(boards, "greenhouse:acme", "greenhouse", [5] * (policy.MIN_COMPLETE_HISTORY - 1))
    assert d["action"] == "hold" and boards["greenhouse:acme"]["interval"] == 240


def test_record_churn_returns_toward_floor_never_below():
    boards = {"greenhouse:acme": {"interval": 960, "streak": 20, "completeCount": 20, "seen": [5] * 6,
                                  "lastCompleteAt": iso(NOW - timedelta(hours=4))}}
    d = _feed(boards, "greenhouse:acme", "greenhouse", [6, 7, 8, 9, 10, 11])
    assert d["action"] == "increase_cadence" and boards["greenhouse:acme"]["interval"] >= 240


def test_record_failure_resets_to_floor():
    boards = {"greenhouse:acme": {"interval": 960, "streak": 20, "completeCount": 20, "seen": [5] * 6}}
    d = ac.record(boards, "greenhouse:acme", "greenhouse", 240, NOW, ok=False, seen=None)
    assert d["action"] == "reset_to_floor" and boards["greenhouse:acme"]["interval"] == 240
    assert boards["greenhouse:acme"]["streak"] == 0


@pytest.mark.parametrize("provider", ["lever", "ashby"])
def test_single_response_providers_are_vetoed_by_the_simulator_policy(provider):
    boards: dict = {}
    d = _feed(boards, f"{provider}:x", provider, [5] * 12)
    assert d["action"] == "hold" and "single_response_source" in d["reason"]
    assert boards[f"{provider}:x"]["interval"] == 240


def test_corrupt_or_oversized_state_means_everything_due(tmp_path):
    p = tmp_path / "s.json"
    p.write_text("{not json")
    assert ac.load_state(str(p)) == ({}, "corrupt")
    p.write_text(json.dumps({"version": 99, "boards": {}}))
    assert ac.load_state(str(p)) == ({}, "invalid")
    assert ac.load_state(None) == ({}, "missing")


def test_state_round_trip(tmp_path):
    p = str(tmp_path / "d" / "s.json")
    ac.save_state(p, {"greenhouse:acme": {"interval": 480}})
    assert ac.load_state(p) == ({"greenhouse:acme": {"interval": 480}}, "ok")


def test_simulator_guard_allows_only_this_module():
    here = Path(run_ingestion.__file__).parent
    importers = sorted(py.name for py in here.glob("*.py")
                       if not py.name.startswith("test_") and py.name != "cadence_policy_simulator.py"
                       and "cadence_policy_simulator" in py.read_text(encoding="utf-8"))
    assert importers == ["adaptive_cadence.py"]
    src = (here / "adaptive_cadence.py").read_text(encoding="utf-8")
    for word in ("httpx", "requests", "supabase", "urllib", "psycopg"):
        assert word not in src.split('"""', 2)[2]  # code only, not the docstring


# ---------- through the real run path ----------

class RunPath(CallerBase):
    def run_ac(self, extra_env: dict[str, str], *, dry_run=False, drop=("ADAPTIVE_CADENCE", "ADAPTIVE_CADENCE_STATE_PATH")):
        async def no_sleep(_s: float) -> None:
            return None

        self.env.log, self.env.patches = [], []
        kwargs = dict(sources=["layer1"], seeds_path=self.seeds, dry_run=dry_run, transport=httpx.MockTransport(self.env.handler))
        kwargs.update(max_rows=None) if dry_run else kwargs.update(max_rows=None, allow_uncapped=True, no_expire=False, allow_expire=True)
        with patch.dict(os.environ, {**ENV, **extra_env}, clear=False), \
                patch.object(run_ingestion, "load_dotenv_into_env", lambda: None), \
                patch.object(run_ingestion, "SupabaseSetDiffWriter", FakeWriter), \
                patch.object(rate_limiter.asyncio, "sleep", no_sleep):
            for k in drop:
                if k not in extra_env:
                    os.environ.pop(k, None)
            return asyncio.run(run_ingestion.run_master_ingestion(**kwargs))

    @property
    def ac_state(self) -> str:
        return str(Path(self.tmp.name) / "ac" / "state.json")

    def seed_state(self, boards):
        ac.save_state(self.ac_state, boards)

    def test_flag_off_schedule_is_byte_for_byte_unchanged_and_module_untouched(self):
        def boom(*_a, **_k):
            raise AssertionError("adaptive cadence touched while OFF")

        self.seed_state({"greenhouse:acme": {"interval": 1440, "lastAttemptAt": iso(datetime.now(timezone.utc))}})
        before = Path(self.ac_state).read_bytes()
        expected = json.dumps([p["id"] for p in run_ingestion.select_sources(run_ingestion.plan_sources(SEEDS), {"layer1"}, None)])
        reports = []
        for env in ({}, {"ADAPTIVE_CADENCE": "off"}, {"ADAPTIVE_CADENCE": "bogus", "ADAPTIVE_CADENCE_STATE_PATH": self.ac_state}):
            with patch.object(ac, "plan", boom), patch.object(ac, "load_state", boom), \
                    patch.object(ac, "load_floors", boom), patch.object(ac, "record", boom), patch.object(ac, "save_state", boom):
                rep = self.run_ac(env)
            reports.append(rep)
            assert json.dumps(rep["selected_sources"]) == expected
            assert "adaptive_cadence" not in rep
            assert sorted({h for h, *_ in self.env.log}) == ["ashby", "greenhouse", "lever"]
        assert Path(self.ac_state).read_bytes() == before
        # wall-clock stamps differ run to run; everything else must be identical
        strip = lambda r: re.sub(r"2\d{3}-\d\d-\d\dT[0-9:.]+\+00:00", "<ts>", json.dumps(r, sort_keys=True, default=str))  # noqa: E731
        assert strip(reports[0]) == strip(reports[1]) == strip(reports[2])

    def test_on_skips_a_not_due_board_and_fetches_the_rest(self):
        self.seed_state({"greenhouse:acme": {"interval": 960, "streak": 8, "completeCount": 8, "seen": [3] * 6,
                                             "lastAttemptAt": iso(datetime.now(timezone.utc) - timedelta(hours=1))}})
        rep = self.run_ac({"ADAPTIVE_CADENCE": "on", "ADAPTIVE_CADENCE_STATE_PATH": self.ac_state})
        assert "greenhouse" not in {h for h, *_ in self.env.log}
        assert "greenhouse:acme" not in rep["selected_sources"]
        assert [d["source"] for d in rep["adaptive_cadence"]["skipped"]] == ["greenhouse:acme"]
        assert "greenhouse:acme" not in self.env.patches  # a skipped board is never expired
        boards, status = ac.load_state(self.ac_state)
        assert status == "ok" and boards["greenhouse:acme"]["interval"] == 960  # untouched while skipped
        assert {"lever:foo", "ashby:bar"} <= set(boards)

    def test_on_persistence_failure_resets_fetched_boards_to_floor(self):
        self.seed_state({"greenhouse:acme": {"interval": 960, "lastAttemptAt": iso(datetime.now(timezone.utc) - timedelta(days=1))}})
        FakeWriter.persistence_failed = True
        rep = self.run_ac({"ADAPTIVE_CADENCE": "on", "ADAPTIVE_CADENCE_STATE_PATH": self.ac_state})
        boards, _ = ac.load_state(self.ac_state)
        assert boards["greenhouse:acme"]["interval"] == 240
        assert {d["action"] for d in rep["adaptive_cadence"]["decisions"]} == {"reset_to_floor"}

    def test_dry_run_mode_reports_would_skip_fetches_everything_writes_no_state(self):
        self.seed_state({"greenhouse:acme": {"interval": 960, "lastAttemptAt": iso(datetime.now(timezone.utc) - timedelta(hours=1))}})
        before = Path(self.ac_state).read_bytes()
        rep = self.run_ac({"ADAPTIVE_CADENCE": "dry_run", "ADAPTIVE_CADENCE_STATE_PATH": self.ac_state})
        assert sorted({h for h, *_ in self.env.log}) == ["ashby", "greenhouse", "lever"]
        assert [d["source"] for d in rep["adaptive_cadence"]["would_skip"]] == ["greenhouse:acme"]
        assert "skipped" not in rep["adaptive_cadence"]
        assert Path(self.ac_state).read_bytes() == before

    def test_on_without_state_path_never_skips(self):
        rep = self.run_ac({"ADAPTIVE_CADENCE": "on"})
        assert rep["adaptive_cadence"]["mode"] == "dry_run"
        assert sorted({h for h, *_ in self.env.log}) == ["ashby", "greenhouse", "lever"]

    def test_ingest_dry_run_never_writes_state(self):
        rep = self.run_ac({"ADAPTIVE_CADENCE": "on", "ADAPTIVE_CADENCE_STATE_PATH": self.ac_state}, dry_run=True)
        assert rep["adaptive_cadence"]["mode"] == "on"
        assert not Path(self.ac_state).exists()
