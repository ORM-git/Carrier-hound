"""Row 78 Python wiring: builder mirrors fetch-evidence-v1; writer posts to the rpc and never raises."""
from __future__ import annotations

import asyncio
import json
import unittest

import httpx

from scripts.scraper.fetch_evidence import (
    FETCH_EVIDENCE_VERSION,
    PY_INGEST_MAPPING_VERSION,
    build_source_run_evidence,
    persist_fetch_evidence,
)

BASE = dict(
    source="greenhouse",
    board="acme",
    started_at="2026-11-30T10:00:00+00:00",
    finished_at="2026-11-30T10:00:02+00:00",
)


class BuilderTests(unittest.TestCase):
    def test_version_pipeline_and_mapping_version_pinned(self) -> None:
        ev = build_source_run_evidence(**BASE, fetched=5, mapped=5, ok=True)
        self.assertEqual(ev["version"], FETCH_EVIDENCE_VERSION)
        self.assertEqual(ev["pipeline"], "python")
        self.assertEqual(ev["schemaMappingVersion"], PY_INGEST_MAPPING_VERSION)

    def test_successful_run_is_honestly_incomplete_without_a_declaration(self) -> None:
        ev = build_source_run_evidence(**BASE, fetched=20, mapped=18, ok=True)
        self.assertEqual(ev["pages"], [{"index": 0, "status": "ok", "httpStatus": None, "jobsReturned": 20}])
        self.assertEqual(ev["mappedJobs"], 18)
        self.assertEqual(ev["completeness"], {"complete": False, "reason": "total_unknown"})

    def test_declared_single_response_source_completes_only_when_nothing_dropped(self) -> None:
        ev = build_source_run_evidence(**BASE, fetched=7, mapped=7, ok=True, single_response_source=True)
        self.assertEqual(ev["completeness"], {"complete": True, "reason": "single_response_source"})
        ev = build_source_run_evidence(**BASE, fetched=7, mapped=5, ok=True, single_response_source=True)
        self.assertFalse(ev["completeness"]["complete"])

    def test_empty_ok_run_is_not_proof_of_an_empty_board(self) -> None:
        ev = build_source_run_evidence(**BASE, fetched=0, mapped=0, ok=True)
        self.assertEqual(ev["completeness"], {"complete": False, "reason": "empty_without_reported_total"})

    def test_failed_run_is_page_error_with_zero_mapped(self) -> None:
        ev = build_source_run_evidence(**BASE, fetched=0, mapped=0, ok=False)
        self.assertEqual(ev["pages"], [{"index": 0, "status": "error", "httpStatus": None, "jobsReturned": 0}])
        self.assertEqual(ev["mappedJobs"], 0)
        self.assertEqual(ev["completeness"], {"complete": False, "reason": "page_error"})

    def test_finished_before_started_raises(self) -> None:
        with self.assertRaises(ValueError):
            build_source_run_evidence(
                **{**BASE, "started_at": "2026-11-30T10:00:02+00:00", "finished_at": "2026-11-30T10:00:00+00:00"},
                fetched=1, mapped=1, ok=True,
            )


class WriterTests(unittest.TestCase):
    CREDENTIALS = ("https://example.supabase.co", "service-key")

    def _run(self, handler, evidence):
        async def go():
            transport = httpx.MockTransport(handler)
            async with httpx.AsyncClient(transport=transport) as client:
                return await persist_fetch_evidence(client, self.CREDENTIALS, evidence)

        return asyncio.run(go())

    def test_posts_evidence_to_the_record_rpc_with_service_headers(self) -> None:
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["url"] = str(request.url)
            seen["apikey"] = request.headers.get("apikey")
            seen["auth"] = request.headers.get("authorization")
            seen["body"] = json.loads(request.content.decode())
            return httpx.Response(200, json="evidence-id-1")

        evidence = build_source_run_evidence(**BASE, fetched=3, mapped=3, ok=True)
        ok, err = self._run(handler, evidence)
        self.assertEqual((ok, err), (True, None))
        self.assertEqual(seen["url"], "https://example.supabase.co/rest/v1/rpc/record_job_fetch_evidence")
        self.assertEqual(seen["apikey"], "service-key")
        self.assertEqual(seen["auth"], "Bearer service-key")
        self.assertEqual(seen["body"], {"p": evidence})

    def test_http_error_is_reported_not_raised(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, json={"message": "boom"})

        ok, err = self._run(handler, build_source_run_evidence(**BASE, fetched=1, mapped=1, ok=True))
        self.assertFalse(ok)
        self.assertIn("HTTP 500", err)

    def test_transport_error_is_reported_not_raised(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("no route")

        ok, err = self._run(handler, build_source_run_evidence(**BASE, fetched=1, mapped=1, ok=True))
        self.assertFalse(ok)
        self.assertIn("transport error", err)


if __name__ == "__main__":
    unittest.main()
