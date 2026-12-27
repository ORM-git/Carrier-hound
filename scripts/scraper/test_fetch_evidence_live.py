"""Offline tests for fetch_evidence_live (row 78, Python live half). Sockets blocked; httpx
MockTransport stands in for PostgREST. The emitter must never raise and must self-disable on a
missing RPC."""

import socket
from datetime import datetime, timezone

import asyncio

import httpx
import pytest

from scripts.scraper import fetch_evidence_live as live

T0 = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
T1 = datetime(2026, 12, 1, 0, 1, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def blocked(*a, **k):
        raise AssertionError("network access attempted")
    for name in ("connect", "connect_ex", "sendto", "sendall"):
        monkeypatch.setattr(socket.socket, name, blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)


@pytest.fixture(autouse=True)
def reset_disabled():
    live._disabled = False
    yield
    live._disabled = False


def rep(**over):
    base = {"source": "acme", "source_type": "greenhouse", "status": "ok", "completed": True,
            "is_full_coverage": True, "unchanged": False, "fetched": 5, "jobs": [], "error": None}
    base.update(over)
    return base


def client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


class TestBuildEvidence:
    def test_ok_run_shape(self):
        e = live.build_evidence_from_report(rep(), T0, T1)
        assert e["version"] == "fetch-evidence-v1"
        assert e["source"] == "greenhouse" and e["board"] == "acme" and e["pipeline"] == "python"
        assert e["schemaMappingVersion"] == "py-ingest-map-v1"
        assert e["pages"] == [{"index": 0, "status": "ok", "httpStatus": None, "jobsReturned": 5}]
        assert e["reportedTotal"] is None and e["mappedJobs"] == 5
        # no declared total and not a single-response provider: never complete
        assert e["completeness"] == {"complete": False, "reason": "total_unknown"}

    def test_failed_run_is_one_error_page(self):
        e = live.build_evidence_from_report(rep(status="failed", completed=False, fetched=0, error="boom"), T0, T1)
        assert e["pages"] == [{"index": 0, "status": "error", "httpStatus": None, "jobsReturned": 0}]
        assert e["mappedJobs"] == 0
        assert e["completeness"] == {"complete": False, "reason": "page_error"}

    def test_partial_coverage_source_is_capped_never_complete(self):
        e = live.build_evidence_from_report(rep(source_type="ashby", is_full_coverage=False), T0, T1)
        assert e["completeness"] == {"complete": False, "reason": "capped"}

    def test_single_response_provider_can_be_complete(self):
        e = live.build_evidence_from_report(rep(source_type="ashby"), T0, T1)
        assert e["completeness"] == {"complete": True, "reason": "single_response_source"}

    def test_rate_limited_board_names_its_cause(self):
        # 25 Dec: 8 of 12 workday boards were refused with HTTP 429 and every row said page_error with
        # httpStatus null. The fetcher measures the status; the row must carry it.
        e = live.build_evidence_from_report(
            rep(status="failed", completed=False, fetched=0,
                measures={"trigger_status": 429, "error_class": "rate_limited_429"}), T0, T1)
        assert e["pages"] == [{"index": 0, "status": "rate_limited", "httpStatus": 429, "jobsReturned": 0}]
        assert e["completeness"] == {"complete": False, "reason": "page_rate_limited"}

    def test_a_server_error_is_still_a_plain_page_error(self):
        e = live.build_evidence_from_report(
            rep(status="failed", completed=False, fetched=0, measures={"trigger_status": 503}), T0, T1)
        assert e["pages"][0]["httpStatus"] == 503
        assert e["pages"][0]["status"] == "error"
        assert e["completeness"] == {"complete": False, "reason": "page_error"}

    def test_no_measured_status_invents_no_cause(self):
        e = live.build_evidence_from_report(
            rep(status="failed", completed=False, fetched=0, measures={}), T0, T1)
        assert e["pages"][0] == {"index": 0, "status": "error", "httpStatus": None, "jobsReturned": 0}
        assert e["completeness"] == {"complete": False, "reason": "page_error"}

    def test_a_completed_board_never_reports_a_failure_status(self):
        # measures survive from the fetch even on a board that recovered; a completed read is ok.
        e = live.build_evidence_from_report(
            rep(source_type="ashby", measures={"trigger_status": 429}), T0, T1)
        assert e["pages"][0] == {"index": 0, "status": "ok", "httpStatus": None, "jobsReturned": 5}
        assert e["completeness"] == {"complete": True, "reason": "single_response_source"}

    def test_the_row_and_the_expiry_verdict_agree(self):
        r = rep(status="failed", completed=False, fetched=0, measures={"trigger_status": 429})
        assert live.board_completeness(r) == live.build_evidence_from_report(r, T0, T1)["completeness"]

    def test_zero_job_full_board_is_not_complete(self):
        e = live.build_evidence_from_report(rep(source_type="lever", fetched=0), T0, T1)
        assert e["completeness"] == {"complete": False, "reason": "empty_without_reported_total"}


class TestEmit:
    def test_posts_exact_rpc_payload(self):
        asyncio.run(self._posts_exact_rpc_payload())

    async def _posts_exact_rpc_payload(self):
        seen = {}

        def handler(request):
            seen["url"] = str(request.url)
            seen["apikey"] = request.headers.get("apikey")
            import json as _json
            seen["body"] = _json.loads(request.content)
            return httpx.Response(200, json="uuid-1")

        async with client(handler) as c:
            await live.emit_fetch_evidence(c, "https://db.example", "service-key-0123456789", rep(), T0, T1)
        assert seen["url"] == "https://db.example/rest/v1/rpc/record_job_fetch_evidence"
        assert seen["apikey"] == "service-key-0123456789"
        assert seen["body"]["p"]["version"] == "fetch-evidence-v1"
        assert live._disabled is False

    def test_missing_rpc_disables_rest_of_run(self):
        asyncio.run(self._missing_rpc_disables_rest_of_run())

    async def _missing_rpc_disables_rest_of_run(self):
        calls = []

        def handler(request):
            calls.append(1)
            return httpx.Response(404, json={"code": "PGRST202", "message": "function not found"})

        async with client(handler) as c:
            await live.emit_fetch_evidence(c, "https://db.example", "service-key-0123456789", rep(), T0, T1)
            assert live._disabled is True
            await live.emit_fetch_evidence(c, "https://db.example", "service-key-0123456789", rep(), T0, T1)
        assert len(calls) == 1  # second call never hit the wire

    def test_http_error_is_non_fatal_and_stays_enabled(self):
        asyncio.run(self._http_error_is_non_fatal_and_stays_enabled())

    async def _http_error_is_non_fatal_and_stays_enabled(self):
        def handler(request):
            return httpx.Response(500, text="boom")

        async with client(handler) as c:
            await live.emit_fetch_evidence(c, "https://db.example", "service-key-0123456789", rep(), T0, T1)
        assert live._disabled is False

    def test_transport_error_never_raises(self):
        asyncio.run(self._transport_error_never_raises())

    async def _transport_error_never_raises(self):
        def handler(request):
            raise httpx.ConnectError("down")

        async with client(handler) as c:
            await live.emit_fetch_evidence(c, "https://db.example", "service-key-0123456789", rep(), T0, T1)
        assert live._disabled is False


class TestWriterRouting:
    """Row 78 BLT fix: emission is routed through the writer after successful persistence."""

    def test_writer_has_record_fetch_evidence(self):
        import inspect
        from scripts.scraper.engine import SupabaseSetDiffWriter
        assert inspect.iscoroutinefunction(SupabaseSetDiffWriter.record_fetch_evidence)

    def test_writer_method_posts_via_emitter(self):
        from scripts.scraper.engine import SupabaseSetDiffWriter
        calls = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append((request.method, request.url.path))
            return httpx.Response(200, json=None)

        async def go():
            writer = SupabaseSetDiffWriter("https://proj.supabase.co", "svc-key")
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                await writer.record_fetch_evidence(client, rep(), T0, T1)

        asyncio.run(go())
        assert calls == [("POST", "/rest/v1/rpc/record_job_fetch_evidence")]
