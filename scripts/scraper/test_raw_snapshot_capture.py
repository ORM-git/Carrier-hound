"""Row 25 second slice: capture + wiring of raw snapshots in the Python pipeline. httpx.MockTransport only: no network, no DB."""

from __future__ import annotations

import asyncio
import json
import re
import unittest
from pathlib import Path

import httpx

from scripts.scraper import raw_snapshots as rs

ON = {"RAW_SOURCE_SNAPSHOTS_ENABLED": "true"}
DB = "https://db.example.supabase.co"
KEY = "service-role-fixture-key-000000"
BOARD = "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true&api_key=SECRET123"


def run(coro):
    return asyncio.run(coro)


class Rpc:
    """Fake record_raw_source_snapshot: dedupes by sha256 like the DB unique index."""

    def __init__(self, fail: bool = False) -> None:
        self.calls: list[dict] = []
        self.seen: set[str] = set()
        self.fail = fail

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/rpc/record_raw_source_snapshot"):
            if self.fail:
                return httpx.Response(500, text="boom")
            body = json.loads(request.content)
            self.calls.append({"args": body, "headers": dict(request.headers)})
            sha = body["p_payload"]
            created = sha not in self.seen
            self.seen.add(sha)
            return httpx.Response(200, json=[{"snapshot_id": f"s{len(self.seen)}", "created": created}])
        if request.url.path.endswith("/boards/acme/jobs"):
            return httpx.Response(200, json={"jobs": [{"id": 1, "title": "Engineer"}]}, headers={"content-type": "application/json"})
        if request.url.path.endswith("/gone"):
            return httpx.Response(404, text="nope")
        if request.url.path.endswith("/moved"):
            return httpx.Response(302, headers={"location": "https://boards-api.greenhouse.io/v1/boards/acme/jobs"})
        return httpx.Response(200, text="<html>page</html>", headers={"content-type": "text/html"})


def client(rpc: Rpc, hooks: dict) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(rpc), follow_redirects=True,
                             headers={"User-Agent": "test", "Cookie": "session=abc"}, **hooks)


def writer_for(c: httpx.AsyncClient, cfg: dict):
    async def w(key: str, item: dict) -> dict:
        return await rs.write_snapshot(c, DB, KEY, source_key=key, source_url=item["url"], content_type=item["content_type"],
                                       fetched_at=item["fetched_at"], body=item["body"], cfg=cfg)
    return w


class FlagOff(unittest.TestCase):
    def test_off_dry_run_or_no_credentials_adds_no_hook(self) -> None:
        for cfg, dry, creds in [(rs.snapshot_config({}), False, True), (rs.snapshot_config(ON), True, True),
                                (rs.snapshot_config(ON), False, False), (rs.snapshot_config({"RAW_SOURCE_SNAPSHOTS_ENABLED": "TRUE"}), False, True)]:
            self.assertEqual(rs.client_hooks(cfg, dry_run=dry, has_credentials=creds), {})
        self.assertIn("event_hooks", rs.client_hooks(rs.snapshot_config(ON), dry_run=False, has_credentials=True))

    def test_hook_outside_a_scope_captures_nothing(self) -> None:
        rpc = Rpc()

        async def go():
            async with client(rpc, rs.client_hooks(rs.snapshot_config(ON), dry_run=False, has_credentials=True)) as c:
                r = await c.get(BOARD)
                return r.json()
        self.assertEqual(run(go()), {"jobs": [{"id": 1, "title": "Engineer"}]})
        self.assertEqual(rpc.calls, [])

    def test_run_ingestion_builds_the_client_with_the_hooks_spread_and_wraps_every_source(self) -> None:
        src = Path("scripts/scraper/run_ingestion.py").read_text(encoding="utf8")
        self.assertIn("snap_hooks = raw_snapshots.client_hooks(snap_cfg, dry_run=dry_run, has_credentials=credentials is not None)", src)
        self.assertIn("        **snap_hooks,\n    ) as client:", src)
        self.assertIn('run_isolated_source(p["id"], p["type"], snap(p["id"], factory(p)),', src)
        self.assertIn('run_isolated_source(sid, "workday", snap(sid, fetch), is_full_coverage=False)', src)
        self.assertIn("if snap_hooks else f", src)
        self.assertIn('**({"raw_snapshots": raw_snapshots.summarize(snapshot_results)} if snap_hooks else {}),', src)


class Capture(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = rs.snapshot_config(ON)

    def go(self, rpc: Rpc, fetch, sink: list):
        async def main():
            async with client(rpc, rs.client_hooks(self.cfg, dry_run=False, has_credentials=True)) as c:
                return await rs.with_capture("greenhouse:acme", lambda: fetch(c), writer_for(c, self.cfg), sink)()
        return run(main())

    def test_fetch_result_unchanged_and_body_written_with_redacted_url(self) -> None:
        rpc, sink = Rpc(), []

        async def fetch(c):
            return (await c.get(BOARD)).json()
        self.assertEqual(self.go(rpc, fetch, sink), {"jobs": [{"id": 1, "title": "Engineer"}]})
        self.assertEqual([s["status"] for s in sink], ["written"])
        args = rpc.calls[0]["args"]
        self.assertEqual(args["p_source_key"], "greenhouse:acme")
        self.assertNotIn("SECRET123", args["p_source_url"])
        self.assertNotIn("api_key", args["p_source_url"])
        self.assertEqual(bytes.fromhex(args["p_payload"][2:]), json.dumps({"jobs": [{"id": 1, "title": "Engineer"}]}, separators=(",", ":")).encode())  # exact bytes as served
        dumped = json.dumps(args).lower()
        for secret in ("cookie", "session=abc", "user-agent", "authorization"):
            self.assertNotIn(secret, dumped)

    def test_only_2xx_final_bodies_and_never_the_rpc_response(self) -> None:
        rpc, sink = Rpc(), []

        async def fetch(c):
            await c.get("https://x.example/gone")   # 404: not captured
            await c.get("https://x.example/moved")  # 302 then 200: only the final 200 body
            return "ok"
        self.go(rpc, fetch, sink)
        self.assertEqual(len(rpc.calls), 1)
        self.assertEqual(len(sink), 1)

    def test_identical_bytes_dedupe_to_duplicate(self) -> None:
        rpc, sink = Rpc(), []

        async def fetch(c):
            await c.get(BOARD)
            await c.get(BOARD)
        self.go(rpc, fetch, sink)
        self.assertEqual([s["status"] for s in sink], ["written", "duplicate"])

    def test_at_most_25_bodies_per_source(self) -> None:
        rpc, sink = Rpc(), []

        async def fetch(c):
            for i in range(30):
                await c.get(f"https://x.example/p{i}")
        self.go(rpc, fetch, sink)
        self.assertEqual(len(sink), rs.MAX_CAPTURES_PER_SOURCE)

    def test_oversized_body_is_skipped_not_written(self) -> None:
        self.cfg = rs.snapshot_config({**ON, "RAW_SOURCE_SNAPSHOT_MAX_BYTES": "10"})
        rpc, sink = Rpc(), []

        async def fetch(c):
            await c.get(BOARD)
        self.go(rpc, fetch, sink)
        self.assertEqual(sink[0]["status"], "skipped")
        self.assertEqual(sink[0]["reason"], "oversized")
        self.assertEqual(rpc.calls, [])

    def test_write_failure_never_breaks_the_fetch(self) -> None:
        rpc, sink = Rpc(fail=True), []

        async def fetch(c):
            return (await c.get(BOARD)).status_code
        self.assertEqual(self.go(rpc, fetch, sink), 200)
        self.assertEqual(sink[0]["status"], "failed")

    def test_writer_exception_is_recorded_not_raised_and_fetch_errors_still_propagate(self) -> None:
        sink: list = []

        async def boom(key, item):
            raise RuntimeError("x")

        async def main():
            async with client(Rpc(), rs.client_hooks(self.cfg, dry_run=False, has_credentials=True)) as c:
                async def fetch():
                    await c.get(BOARD)
                    raise ValueError("source failed")
                await rs.with_capture("k", fetch, boom, sink)()
        with self.assertRaises(ValueError):
            run(main())
        self.assertEqual(sink, [{"source": "k", "status": "failed", "reason": "write_error", "detail": "RuntimeError"}])

    def test_concurrent_sources_keep_separate_scopes(self) -> None:
        rpc, sink = Rpc(), []

        async def main():
            async with client(rpc, rs.client_hooks(self.cfg, dry_run=False, has_credentials=True)) as c:
                w = writer_for(c, self.cfg)
                a = rs.with_capture("a", lambda: c.get("https://x.example/a1"), w, sink)
                b = rs.with_capture("b", lambda: c.get("https://x.example/b1"), w, sink)
                await asyncio.gather(asyncio.create_task(a()), asyncio.create_task(b()))
        run(main())
        by = {s["source"]: s for s in sink}
        self.assertEqual(sorted(by), ["a", "b"])
        urls = sorted(c["args"]["p_source_url"] for c in rpc.calls)
        self.assertTrue(re.search(r"/a1$", urls[0]) and re.search(r"/b1$", urls[1]))

    def test_summary_counts(self) -> None:
        self.assertEqual(rs.summarize([{"status": "written"}, {"status": "duplicate"}, {"status": "skipped", "reason": "oversized"}]),
                         {"written": 1, "duplicate": 1, "skipped_oversized": 1})


if __name__ == "__main__":
    unittest.main()
