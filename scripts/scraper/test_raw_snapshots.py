"""Unit tests for raw_snapshots (row 25). Fake async client only: no network, no DB."""

from __future__ import annotations

import asyncio
import hashlib
import json
import unittest
from datetime import datetime, timezone

from scripts.scraper import raw_snapshots as rs

ON = {"RAW_SOURCE_SNAPSHOTS_ENABLED": "true"}
NOW = datetime(2026, 11, 30, 3, 0, tzinfo=timezone.utc)
KEY = "service-role-fixture-key"


class FakeResp:
    def __init__(self, status: int, payload: object) -> None:
        self.status_code = status
        self.text = json.dumps(payload)
        self._payload = payload

    def json(self) -> object:
        return self._payload


class FakeClient:
    def __init__(self, resp: FakeResp | Exception) -> None:
        self.resp, self.calls = resp, []

    async def post(self, url: str, headers: dict, json: dict) -> FakeResp:
        self.calls.append((url, headers, json))
        if isinstance(self.resp, Exception):
            raise self.resp
        return self.resp


def write(client: FakeClient, body: bytes = b'{"jobs":[]}', env: dict | None = None, **kw):
    return asyncio.run(rs.write_snapshot(
        client, "https://proj.supabase.co", KEY, source_key="greenhouse:acme",
        source_url=kw.pop("url", "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"),
        content_type=kw.pop("content_type", "application/json; charset=utf-8"), fetched_at=NOW, body=body,
        cfg=rs.snapshot_config({**ON, **(env or {})}), **kw))


class RawSnapshotTests(unittest.TestCase):
    def test_disabled_by_default_makes_no_call(self) -> None:
        client = FakeClient(FakeResp(200, []))
        out = asyncio.run(rs.write_snapshot(client, "https://p", KEY, source_key="s", source_url="https://x/",
                                            content_type=None, fetched_at=NOW, body=b"x", cfg=rs.snapshot_config({})))
        self.assertEqual(out, {"status": "skipped", "reason": "disabled"})
        self.assertEqual(client.calls, [])

    def test_written_and_duplicate(self) -> None:
        body = b'{"jobs":[1]}'
        out = write(FakeClient(FakeResp(200, [{"snapshot_id": "s1", "created": True}])), body)
        self.assertEqual(out, {"status": "written", "snapshot_id": "s1", "sha256": hashlib.sha256(body).hexdigest(), "bytes": len(body)})
        self.assertEqual(write(FakeClient(FakeResp(200, [{"snapshot_id": "s1", "created": False}])), body)["status"], "duplicate")

    def test_rpc_args_carry_bytes_and_no_request_material(self) -> None:
        client = FakeClient(FakeResp(200, [{"snapshot_id": "s1", "created": True}]))
        write(client, url="https://u:p@boards.example/jobs?page=2&api_key=SECRET&token=T#frag")
        url, _headers, args = client.calls[0]
        self.assertTrue(url.endswith("/rest/v1/rpc/record_raw_source_snapshot"))
        self.assertEqual(args["p_payload"], "\\x" + b'{"jobs":[]}'.hex())
        self.assertEqual(args["p_source_url"], "https://boards.example/jobs?page=2")
        self.assertEqual(args["p_content_type"], "application/json; charset=utf-8")
        self.assertNotIn("p_retention_days", args)  # database default
        dumped = json.dumps(args)
        for leak in ("SECRET", "u:p", "frag", "token", KEY, "cookie", "header"):
            self.assertNotIn(leak, dumped)

    def test_oversized_is_skipped_not_truncated(self) -> None:
        client = FakeClient(FakeResp(200, []))
        out = write(client, b"x" * 11, env={"RAW_SOURCE_SNAPSHOT_MAX_BYTES": "10"})
        self.assertEqual((out["status"], out["reason"], out["bytes"]), ("skipped", "oversized", 11))
        self.assertEqual(client.calls, [])

    def test_cap_cannot_exceed_hard_ceiling(self) -> None:
        self.assertEqual(rs.snapshot_config({"RAW_SOURCE_SNAPSHOT_MAX_BYTES": "999999999"})["max_bytes"], rs.HARD_MAX_BYTES)

    def test_missing_table_is_structured_skip(self) -> None:
        out = write(FakeClient(FakeResp(404, {"code": "PGRST202", "message": "Could not find the function"})))
        self.assertEqual((out["status"], out["reason"]), ("skipped", "table_missing"))

    def test_errors_never_raise_or_leak(self) -> None:
        out = write(FakeClient(FakeResp(500, {"message": "boom"})))
        self.assertEqual((out["status"], out["detail"]), ("failed", "HTTP 500"))
        out = write(FakeClient(RuntimeError(f"connect failed with {KEY}")))
        self.assertEqual(out["status"], "failed")
        self.assertNotIn(KEY, json.dumps(out))


if __name__ == "__main__":
    unittest.main()
