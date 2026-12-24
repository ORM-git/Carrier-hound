"""Workday per-board request measurements: observation only, no behavior change. Offline: all HTTP is mocked."""

from __future__ import annotations

import asyncio
import os
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from scripts.scraper import fetchers, ingest_report, rate_limiter
from scripts.scraper.test_workday_isolation import BOARDS, POSTING, SEEDS, Base, ok_page

SEED = SEEDS["layer2_enterprise_json"]["workday_cxs"][0]


def scripted(*responses):
    """Handler returning the given responses (or raising exceptions) in order, then 200 pages."""
    queue = list(responses)

    def handle(_req):
        item = queue.pop(0) if queue else httpx.Response(200, json={"jobPostings": [POSTING]})
        if isinstance(item, Exception):
            raise item
        return item
    return handle


def by_source(report):
    return {s["source"]: s for s in report["sources"]}


class RunnerMeasureTests(Base):
    def setUp(self):
        super().setUp()
        # Equal jitter makes the fallback delay random; pin it to the top of its range so the attempt counts and
        # the message text below are deterministic. The delay still moves between attempts, which is what the
        # page budget is spent against.
        patcher = patch.object(fetchers.random, "uniform", lambda _a, b: b)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_recovered_429_is_a_completed_healthy_board_with_both_statuses(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({"a": scripted(httpx.Response(429, headers={"Retry-After": "1"})), "b": ok_page, "c": ok_page})
        a = by_source(report)["workday:a"]
        self.assertEqual(a["status"], "ok")
        self.assertEqual(a["status_counts"], {"429": 1, "200": 1})
        self.assertEqual((a["http_requests"], a["pages_requested"], a["network_errors"]), (2, 1, 0))
        self.assertEqual(a["retry_after_seconds_seen"], [1.0])
        self.assertIsNone(a["trigger_status"])
        self.assertIsNone(a["error_class"])
        self.assertEqual(a["request_host"], "ta.wd5.myworkdayjobs.com")
        self.assertEqual((a["jobs_fetched"], a["jobs_persisted"]), (1, 1))
        self.assertIsInstance(a["elapsed_seconds"], float)
        self.assertIsNotNone(self.saved()["workday:a"]["last_success_at"], "existing healthy prerequisites hold")

    def test_recovered_request_but_failed_persist_stays_unhealthy(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({"a": scripted(httpx.Response(429, headers={"Retry-After": "1"})), "b": ok_page, "c": ok_page},
                                self.make_writer(persistence_failed=True))
        a = by_source(report)["workday:a"]
        self.assertEqual(a["status_counts"], {"429": 1, "200": 1})
        self.assertIsNone(a["error_class"])
        self.assertEqual(a["jobs_persisted"], 0)
        self.assertIsNone(self.saved()["workday:a"]["last_success_at"], "a successful request alone never makes a board healthy")

    def test_terminal_503_is_server_5xx_not_rate_limited(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({s: (lambda r: httpx.Response(503, headers={"Retry-After": "90000"})) for s in BOARDS})
        a = by_source(report)["workday:a"]
        self.assertEqual((a["trigger_status"], a["error_class"]), (503, "server_5xx"))
        self.assertEqual(a["retry_after_seconds_seen"], [90000.0, 90000.0])
        self.assertEqual(a["http_requests"], 2,
                         "a Retry-After above the ceiling is waited out to the ceiling and retried once, then deferred")

    def test_long_429_records_value_and_later_deferred_boards_get_null_measures(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({s: (lambda r: httpx.Response(429, headers={"Retry-After": "90000"})) for s in BOARDS})
        a = by_source(report)["workday:a"]
        self.assertEqual((a["trigger_status"], a["error_class"], a["retry_after_seconds_seen"]),
                         (429, "rate_limited_429", [90000.0, 90000.0]))
        self.assertIsNone(a["jobs_persisted"], "writes were not attempted")
        self.assertEqual(report["deferred_sources"], [], "every tenant is attempted; none is paused by another's 429")
        fetchers._WORKDAY_COOLDOWN_UNTIL.clear()  # next run is a new process
        again, _ = self.ingest({s: ok_page for s in BOARDS})
        deferred = {d["source"]: d for d in again["deferred_sources"]}
        self.assertEqual(sorted(deferred), ["workday:a", "workday:b", "workday:c"])
        for d in deferred.values():
            self.assertEqual(d["deferred_reason"], d["reason"])
            self.assertTrue(all(d[k] is None for k in ingest_report.WORKDAY_MEASURES), d)

    def test_no_retry_after_header_records_none(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({s: (lambda r: httpx.Response(429)) for s in BOARDS})
        a = by_source(report)["workday:a"]
        self.assertIsNone(a["retry_after_seconds_seen"])
        # No header means a refusal, not pacing: exactly one request, then the board is deferred to a later run.
        self.assertEqual(a["status_counts"], {"429": 1})
        self.assertEqual((a["trigger_status"], a["error_class"]), (429, "rate_limited_429"))

    def test_missing_header_is_reported_as_no_header_and_ends_the_board(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({s: (lambda r: httpx.Response(429)) for s in BOARDS})
        a = by_source(report)["workday:a"]
        self.assertIsNone(a["retry_after_seconds_seen"])
        self.assertIn("no Retry-After", a["error"])
        # Our own computed backoff must never be presented as a server instruction.
        self.assertNotIn("Retry-After 32s", a["error"])
        self.assertNotIn("fallback backoff", a["error"])
        self.assertEqual(a["status_counts"], {"429": 1}, "one attempt per board per run")

    def test_persisted_deferral_is_not_presented_as_this_run_evidence(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({s: (lambda r: httpx.Response(429, headers={"Retry-After": "90000"})) for s in BOARDS})
        self.assertEqual(self.requests, ["a", "a", "b", "b", "c", "c"],
                         "each board spends its ceiling wait and one retry before it is deferred")
        self.assertEqual(report["deferred_sources"], [])
        # Loading a durable deferral in a later run must not present the old event as this-run evidence.
        fetchers._WORKDAY_COOLDOWN_UNTIL.clear()
        again, _ = self.ingest({s: ok_page for s in BOARDS})
        prior = next(d for d in again["deferred_sources"] if d["source"] == "workday:b")
        self.assertTrue(prior["reason"].startswith("persisted cooldown:"), prior)
        self.assertIsNone(prior["http_requests"])

    def test_network_errors_are_counted(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({"a": scripted(httpx.ConnectError("boom")), "b": ok_page, "c": ok_page})
        a = by_source(report)["workday:a"]
        self.assertEqual((a["status"], a["network_errors"], a["http_requests"], a["status_counts"]), ("ok", 1, 2, {"200": 1}))
        # http_requests counts attempts; status_counts only responses received
        self.assertEqual(sum(a["status_counts"].values()), a["http_requests"] - a["network_errors"])
        self.seed_state_all_ok()  # board a completed moments ago; make it eligible again
        report, _ = self.ingest({s: (lambda r: (_ for _ in ()).throw(httpx.ConnectError("boom"))) for s in BOARDS})
        a = by_source(report)["workday:a"]
        n = fetchers.WORKDAY_MAX_RETRIES + 1
        self.assertEqual((a["network_errors"], a["http_requests"], a["status_counts"]), (n, n, {}))
        self.assertEqual((a["trigger_status"], a["error_class"]), ("network", "network"))

    def test_dry_run_jobs_persisted_null_and_no_state(self):
        report, _ = self.ingest({s: ok_page for s in BOARDS}, dry_run=True)
        self.assertFalse(self.state.exists())
        for s in report["sources"]:
            if s["source_type"] == "workday":
                self.assertIsNone(s["jobs_persisted"])
                self.assertEqual(s["http_requests"], 1)

    def test_write_run_jobs_persisted_counts_persisted_keys(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({s: ok_page for s in BOARDS})
        for sid in ("workday:a", "workday:b", "workday:c"):
            self.assertEqual(by_source(report)[sid]["jobs_persisted"], 1)

    def test_duplicate_only_board_keeps_existing_healthy_outcome(self):
        self.seed_state_all_ok()
        writer_cls = self.make_writer()

        async def all_duplicates(_client, jobs, _map):
            return {"inserted": 0, "updated": 0, "skipped_unchanged": 0, "persisted_ids": [], "rejected": [],
                    "persisted_source_keys": [], "inserted_source_keys": [], "updated_source_keys": [],
                    "duplicate_skipped": [{"source_key": f"{j['source_id']}/{j['source_job_id']}", "stage": "insert",
                                           "code": "dup", "reason": "duplicate apply_url"} for j in jobs]}

        writer_cls.return_value.sync_jobs_set_diff = AsyncMock(side_effect=all_duplicates)
        report, _ = self.ingest({s: ok_page for s in BOARDS}, writer_cls)
        self.assertEqual(by_source(report)["workday:a"]["jobs_persisted"], 0)
        self.assertEqual(report["workday"]["persisted"], 3)
        self.assertTrue(all(v["last_success_at"] for v in self.saved().values()))

    def test_summary_renders_measures_and_unknown(self):
        self.seed_state_all_ok()
        report, _ = self.ingest({"a": scripted(httpx.Response(429, headers={"Retry-After": "1"})), "b": ok_page,
                                 "c": lambda r: httpx.Response(503, headers={"Retry-After": "90000"})})
        s = ingest_report.cohort_summary(report, 1, "workday")
        t = s["workday_totals"]
        self.assertEqual((t["boards_measured"], t["http_requests"]), (3, 5),
                         "c's long 503 costs one ceiling wait and one retry; it is the last board, so it pauses nothing")
        self.assertEqual(t["status_counts"], {"200": 2, "429": 1, "503": 2})
        self.assertEqual(t["boards_by_error_class"], {"server_5xx": 1})
        self.assertEqual([b["source"] for b in s["workday_boards"]], ["workday:a", "workday:b", "workday:c"])
        text = ingest_report.render_cohort(s)
        self.assertIn("Workday request measures", text)
        self.assertIn('| workday HTTP status counts | {"200": 2, "429": 1, "503": 2} |', text)
        self.assertIn("| workday:b | tb.wd5.myworkdayjobs.com | 1 |", text)
        # The last board's long 503 is the run's last attempt: two requests, no rows, and its own cooldown.
        self.assertIn("| workday:c | tc.wd5.myworkdayjobs.com | 2 |", text)

        # A report from before this change has no measures: unknown, not zero.
        old = {"dry_run": False, "workday": {"selected": 1}, "sources": [{"source": "workday:a", "source_type": "workday"}]}
        text = ingest_report.render_cohort(ingest_report.cohort_summary(old, 0, "workday"))
        self.assertIn("| workday requests observed / network errors (boards measured) | unknown |", text)
        self.assertIn("| workday:a | unknown | unknown |", text)


class FetcherMeasureTests(Base):
    def go(self, handler, metrics, **env):
        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await fetchers.fetch_workday_cxs(client, rate_limiter.PerHostRateLimiter(1000.0, 1000.0), SEED,
                                                        max_pages=1, polite_delay=0.0, metrics=metrics)
        # Sleeps are patched out: a board that is waited out and retried must record that, not spend the wait
        # inside a test. Wall-clock behaviour is asserted through the recorded delays, never by sitting through them.
        with patch.dict(os.environ, env), patch.object(fetchers.asyncio, "sleep", AsyncMock()):
            return asyncio.run(run())

    def test_pre_request_cooldown_and_page_budget_have_no_trigger_status(self):
        fetchers._WORKDAY_COOLDOWN_UNTIL["ta.wd5.myworkdayjobs.com"] = fetchers.time.monotonic() + 1000
        m = fetchers.new_workday_metrics()
        with self.assertRaises(fetchers.WorkdayRateLimited):
            self.go(ok_page, m)
        # pages_requested is a logical page attempt, not an HTTP request: 1 page entered, 0 requests sent
        self.assertEqual((m["trigger_status"], m["error_class"], m["http_requests"], m["pages_requested"]),
                         (None, "cooldown_active", 0, 1))

        fetchers._WORKDAY_COOLDOWN_UNTIL.clear()
        fetchers._WORKDAY_LAST_TENANT_START = 0.0  # no real tenant-spacing sleep
        fetchers._WORKDAY_TENANT_NEXT["ta.wd5.myworkdayjobs.com"] = fetchers.time.monotonic() + 1000
        m = fetchers.new_workday_metrics()
        with self.assertRaises(fetchers.WorkdayRateLimited):
            self.go(ok_page, m, WORKDAY_PAGE_WAIT_BUDGET_SECONDS="5")
        self.assertEqual((m["trigger_status"], m["error_class"], m["http_requests"], m["pages_requested"]),
                         (None, "page_budget", 0, 1))

    def test_retry_after_only_from_a_present_parseable_header(self):
        # The header is the discriminator, so the two cases must NOT share a request count. A parseable header is
        # the server pacing us: it is honoured and retried, and the retry reaches the 200 that follows. No header,
        # or one we cannot parse, is a refusal: one attempt, no retry, and the board ends there.
        for headers, seen, counts in (
            ({"Retry-After": "2"}, [2.0], {"429": 1, "200": 1}),
            ({}, [], {"429": 1}),
            ({"Retry-After": "soon-ish"}, [], {"429": 1}),
        ):
            with self.subTest(headers=headers):
                fetchers._WORKDAY_COOLDOWN_UNTIL.clear()
                fetchers._WORKDAY_LAST_TENANT_START = 0.0
                fetchers._WORKDAY_TENANT_NEXT.clear()
                m = fetchers.new_workday_metrics()

                async def no_sleep(_s):
                    return None
                with patch.object(fetchers.asyncio, "sleep", no_sleep):
                    try:
                        self.go(scripted(httpx.Response(429, headers=headers)), m)
                    except fetchers.WorkdayRateLimited:
                        pass
                self.assertEqual(m["retry_after_seconds_seen"], seen, "the computed fallback delay is never recorded")
                self.assertEqual(m["status_counts"], counts)

    def test_present_header_error_retains_retry_after_label(self):
        m = fetchers.new_workday_metrics()
        with self.assertRaises(fetchers.WorkdayRateLimited) as err:
            self.go(lambda r: httpx.Response(429, headers={"Retry-After": "90000"}), m)
        self.assertIn("Retry-After 90000s", str(err.exception))
        # A Retry-After past the ceiling is waited out to the ceiling and retried once before the board is
        # deferred, so the header is recorded on each attempt: two requests, not one.
        self.assertEqual(m["retry_after_seconds_seen"], [90000.0, 90000.0])
        self.assertEqual(m["http_requests"], 2)

    def test_malformed_page_is_classified(self):
        m = fetchers.new_workday_metrics()
        with self.assertRaises(RuntimeError):
            self.go(lambda r: httpx.Response(200, json={"total": 0}), m)
        self.assertEqual((m["trigger_status"], m["error_class"]), (200, "malformed"))

    def test_retry_sleep_and_cooldown_identical_with_and_without_collector(self):
        def outcome(metrics, responses, preset_cooldown=0.0, preset_tenant=0.0, env=None):
            clock = [1000.0]
            fetchers._WORKDAY_COOLDOWN_UNTIL.clear()
            if preset_cooldown:
                fetchers._WORKDAY_COOLDOWN_UNTIL["ta.wd5.myworkdayjobs.com"] = clock[0] + preset_cooldown
            fetchers._WORKDAY_TENANT_NEXT.clear()
            if preset_tenant:
                fetchers._WORKDAY_TENANT_NEXT["ta.wd5.myworkdayjobs.com"] = clock[0] + preset_tenant
            fetchers._WORKDAY_LAST_TENANT_START = 0.0
            sleeps: list[float] = []

            async def fake_sleep(s):
                sleeps.append(s)
                clock[0] += s

            with patch.object(fetchers.time, "monotonic", lambda: clock[0]), patch.object(fetchers.asyncio, "sleep", fake_sleep), \
                    patch.object(fetchers.random, "uniform", lambda _a, b: b):
                try:
                    result = ("ok", [j["source_job_id"] for j in self.go(scripted(*responses), metrics, **(env or {}))])
                except Exception as exc:
                    result = (type(exc).__name__, str(exc), getattr(exc, "retry_after", None))
            return result, sleeps, fetchers._WORKDAY_COOLDOWN_UNTIL.get("ta.wd5.myworkdayjobs.com", 0.0) - clock[0]

        n = fetchers.WORKDAY_MAX_RETRIES + 1
        cases = {  # every raise path in _workday_post / fetch_workday_cxs, plus recoveries
            "recovered 429 then 503": ([httpx.Response(429, headers={"Retry-After": "3"}), httpx.Response(503)], {}),
            # A Retry-After above the ceiling is waited to the ceiling and retried, so one long 503 recovers.
            "recovered long Retry-After 503": ([httpx.Response(503, headers={"Retry-After": "90000"})], {}),
            "terminal 429 retries exhausted": ([httpx.Response(429)] * n, {}),
            # A network error retries, but the headerless 429 that follows it is a refusal: the board ends there.
            "network error then headerless 429 is terminal": ([httpx.ConnectError("x"), httpx.Response(429)], {}),
            "terminal network": ([httpx.ConnectError("x")] * n, {}),
            "cooldown_active": ([], {"preset_cooldown": 1000.0}),
            "page_budget": ([], {"preset_tenant": 1000.0, "env": {"WORKDAY_PAGE_WAIT_BUDGET_SECONDS": "5"}}),
            "raise_for_status 404": ([httpx.Response(404)], {}),
            "raise_for_status 500": ([httpx.Response(500)], {}),
            "invalid JSON body": ([httpx.Response(200, content=b"not json")], {}),
            "malformed page": ([httpx.Response(200, json={"total": 0})], {}),
        }
        for name, (responses, kw) in cases.items():
            with self.subTest(name):
                off = outcome(None, list(responses), **kw)
                on = outcome(fetchers.new_workday_metrics(), list(responses), **kw)
                self.assertEqual(off, on)
                self.assertEqual(off[0][0] == "ok", name.startswith("recovered"), off[0])  # the path was really taken


if __name__ == "__main__":
    unittest.main()
