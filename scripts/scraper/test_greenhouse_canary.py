from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx

from scripts.scraper.fetchers import (
    _greenhouse_country_evidence,
    _greenhouse_location_country_evidence,
    _explicit_country_code,
    _greenhouse_salary,
    enrich_greenhouse_pay_transparency,
    fetch_greenhouse,
)
from scripts.scraper.rate_limiter import PerHostRateLimiter


FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "python-greenhouse-canary.json"


def test_greenhouse_country_tokens_are_unambiguous():
    assert _explicit_country_code("Remote US") == "US"
    assert _explicit_country_code("US-Remote") == "US"
    assert _explicit_country_code("Remote in US") == "US"
    assert _explicit_country_code("San Francisco, CA") is None
    assert _explicit_country_code("CA", allow_ambiguous_region_code=True) == "CA"


def test_greenhouse_us_state_country_code_collisions_require_explicit_evidence():
    ambiguous_locations = [
        ("Chicago, IL (On-site)", set()),
        ("Chicago, IL - Hybrid", set()),
        ("Remote - Chicago, IL", set()),
        ("Chicago IL", set()),
        ("chicago, il (hybrid)", set()),
        ("Wilmington, DE - Remote", set()),
        ("Wilmington DE (On-site)", set()),
        ("Remote - Wilmington, DE", set()),
        ("San Francisco, CA (Hybrid)", set()),
        ("San Francisco CA - On-site", set()),
        ("Remote - San Francisco, CA", set()),
        ("San Francisco CA", set()),
        ("Bangalore, IN (Remote)", set()),
        ("Bangalore IN - Hybrid", set()),
        ("Remote - Bangalore, IN", set()),
        ("bangalore in (on-site)", set()),
    ]
    for location, expected in ambiguous_locations:
        assert _greenhouse_location_country_evidence(location) == expected, location

    explicit_locations = [
        ("IL", {"IL"}),
        ("DE", {"DE"}),
        ("CA", {"CA"}),
        ("IN", {"IN"}),
        ("Chicago, IL, US", {"US"}),
        ("Wilmington, DE, United States", {"US"}),
        ("San Francisco, CA, Canada", {"CA"}),
        ("Bangalore, IN, India", {"IN"}),
    ]
    for location, expected in explicit_locations:
        assert _greenhouse_location_country_evidence(location) == expected, location

    metadata_job = {"metadata": [{"name": "Country", "value": "DE"}]}
    assert _greenhouse_country_evidence(metadata_job, "Wilmington, DE (Remote)") == {"DE"}


def test_greenhouse_salary_rounding_matches_typescript_math_round():
    salary = _greenhouse_salary({"pay_input_ranges": [{"min_cents": 10050, "max_cents": 20050, "currency_type": "USD"}]})
    assert salary["salary_min"] == 101
    assert salary["salary_max"] == 201


def test_selected_greenhouse_jobs_fetch_detail_pay_transparency():
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(200, json={"pay_input_ranges": [{
            "min_cents": 12500000, "max_cents": 0, "currency_type": "USD", "title": "Annual salary",
        }]})

    job = {
        "source_id": "greenhouse:stripe", "source_job_id": "stripe-8172510",
        "salary_text": None, "salary_min": None, "salary_max": None,
    }

    async def hydrate():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            await enrich_greenhouse_pay_transparency(
                client, PerHostRateLimiter(default_rps=100), {"token": "stripe"}, [job],
            )

    asyncio.run(hydrate())
    assert len(calls) == 1
    assert calls[0].endswith("/boards/stripe/jobs/8172510?pay_transparency=true")
    # A single stated figure fills both bounds (owner decision, 12 Dec 2026, after he flagged a posting parsed to one
    # side). The pay range here states min_cents 12500000 with max_cents 0, Greenhouse's "no max" sentinel: the
    # pipeline reads a bound it cannot use as unstated, so the one usable figure becomes both the floor and the
    # ceiling. This is the decision, not the code inferring a range - without the provenance flag that would tell
    # "from X" apart from "X", the two are indistinguishable by the time they reach the column.
    assert (job["salary_min"], job["salary_max"]) == (125000, 125000)
    assert job["currency"] == "USD"
    assert job["salary_period"] is None


def test_greenhouse_hourly_title_with_plausible_hourly_amount_stays_hourly():
    salary = _greenhouse_salary({"pay_input_ranges": [{"min_cents": 4500, "max_cents": 6500, "currency_type": "usd", "title": "Hourly rate"}]})
    assert (salary["salary_min"], salary["salary_max"]) == (45, 65)
    assert salary["salary_period"] == "hourly"
    assert salary["salary_period_stated"] is True
    assert salary["salary_text"] == "$45 - $65 /hr"


def test_greenhouse_canary_normalizes_recorded_payload_without_inference_or_truncation():
    payload = json.loads(FIXTURE.read_text(encoding="utf-8-sig"))
    requested: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested.append(str(request.url))
        return httpx.Response(200, json=payload)

    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await fetch_greenhouse(
                client,
                PerHostRateLimiter(default_rps=100),
                {"name": "Stripe", "slug": "stripe", "token": "stripe", "canonical_domain": "stripe.com"},
            )

    jobs = asyncio.run(fetch())
    by_id = {job["source_job_id"]: job for job in jobs}

    assert "content=true" in requested[0]
    assert "pay_transparency=true" in requested[0]
    assert len(jobs) == 22

    hourly = by_id["stripe-8172510"]
    assert hourly["source_id"] == "greenhouse:stripe"
    assert (hourly["salary_min"], hourly["salary_max"]) == (160000, 210000)
    assert hourly["currency"] == "USD"
    # The pay range is titled "Hourly rate" but the amounts are yearly-sized (160k-210k): an hour word alone must not set
    # hourly, so the period stays unknown and the text carries no period suffix (never "/hr", never a guessed "/yr").
    assert hourly["salary_period"] is None
    assert hourly["salary_period_stated"] is False
    assert hourly["salary_text"] == "$160,000 - $210,000"
    assert hourly["posted_at"] == "2026-10-20T10:30:00+00:00"
    assert hourly["last_seen_at"] != hourly["posted_at"]
    assert len(hourly["description"]) > 4000
    assert "Benefits: health coverage and paid leave." in hourly["description"]
    assert "Qualifications:" in hourly["description"]
    assert "\n" in hourly["description"]
    assert "<" not in hourly["description"] and ">" not in hourly["description"]
    assert "alert('xss')" not in hourly["description"]
    assert hourly["country_code"] == "US"
    assert hourly["remote_eligibility"] == "country_restricted"

    mexico = by_id["stripe-8172511"]
    # Same rule: min_cents 5000000, max_cents 0 -> one usable figure, so both bounds.
    assert (mexico["salary_min"], mexico["salary_max"]) == (50000, 50000)
    assert mexico["currency"] == "MXN"
    assert mexico["country_code"] == "MX"
    assert mexico["posted_at"] is None

    one_sided = by_id["stripe-8172512"]
    # min_cents 0, max_cents 6500000: the mirror image of the case above, and it lands the same way for the same
    # reason. A one-sided bound is not a range the pipeline can honour without the provenance flag.
    assert (one_sided["salary_min"], one_sided["salary_max"]) == (65000, 65000)
    assert one_sided["country_code"] is None
    assert one_sided["remote_eligibility"] == "unknown"
    assert one_sided["posted_at"] is None

    missing = by_id["stripe-8172513"]
    assert (missing["salary_text"], missing["salary_min"], missing["salary_max"]) == (None, None, None)
    assert missing["currency"] is None
    assert missing["salary_period"] is None
    assert missing["country_code"] is None
    assert missing["remote_eligibility"] == "worldwide"
    assert missing["posted_at"] is None

    explicit_us_token = by_id["stripe-8172514"]
    assert explicit_us_token["country_code"] == "US"
    assert explicit_us_token["remote_eligibility"] == "country_restricted"

    explicit_metadata = by_id["stripe-8172515"]
    assert explicit_metadata["country_code"] == "CA"
    assert explicit_metadata["remote_eligibility"] == "country_restricted"

    city_without_country = by_id["stripe-8172516"]
    assert city_without_country["country_code"] is None

    multi_country = by_id["stripe-8172517"]
    assert multi_country["country_code"] is None
    assert multi_country["location"] == "Remote US / Canada"
    assert multi_country["remote_scope"] == "remote"
    assert multi_country["remote_eligibility"] == "country_restricted"

    conflicting_metadata = by_id["stripe-8172518"]
    assert conflicting_metadata["country_code"] is None
    assert conflicting_metadata["location"] == "Remote US"
    assert conflicting_metadata["remote_eligibility"] == "country_restricted"

    germany_or_france = by_id["stripe-8172519"]
    assert germany_or_france["country_code"] is None
    assert germany_or_france["location"] == "Remote Germany / France"
    assert germany_or_france["remote_eligibility"] == "country_restricted"

    conflicting_europe_metadata = by_id["stripe-8172520"]
    assert conflicting_europe_metadata["country_code"] is None
    assert conflicting_europe_metadata["remote_eligibility"] == "country_restricted"

    chicago = by_id["stripe-8172521"]
    assert chicago["country_code"] is None
    assert chicago["location"] == "Chicago, IL"

    chicago_us = by_id["stripe-8172522"]
    assert chicago_us["country_code"] == "US"

    wilmington = by_id["stripe-8172523"]
    assert wilmington["country_code"] is None
    assert wilmington["location"] == "Wilmington, DE"

    wilmington_us = by_id["stripe-8172524"]
    assert wilmington_us["country_code"] == "US"

    germany_code_metadata = by_id["stripe-8172525"]
    assert germany_code_metadata["country_code"] == "DE"

    us_canada_metadata = by_id["stripe-8172526"]
    assert us_canada_metadata["country_code"] is None
    assert us_canada_metadata["remote_eligibility"] == "country_restricted"

    for source_job_id, expected_location in {
        "stripe-8172527": "Remote - Chicago, IL",
        "stripe-8172528": "Chicago, IL (Hybrid)",
        "stripe-8172529": "Wilmington, DE (Remote)",
        "stripe-8172530": "Chicago IL",
        "stripe-8172531": "Wilmington DE",
    }.items():
        job = by_id[source_job_id]
        assert job["country_code"] is None
        assert job["location"] == expected_location



def test_pay_detail_404_is_typed_warning_but_other_failures_stay_fatal():
    from unittest.mock import patch, AsyncMock
    import pytest
    async def run(status, payload):
        calls = []
        def handler(request):
            calls.append(str(request.url))
            return httpx.Response(status, json=payload)
        job = {"source_id": "greenhouse:stripe", "source_job_id": "stripe-7337544",
               "salary_min": None, "salary_max": None}
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with patch("scripts.scraper.rate_limiter.asyncio.sleep", AsyncMock()):
                result = await enrich_greenhouse_pay_transparency(client, PerHostRateLimiter(), {"token": "stripe"}, [job])
        return result, job, calls
    warnings, job, calls = asyncio.run(run(404, {}))
    assert len(warnings) == 1 and warnings[0]["code"] == "greenhouse_detail_404"
    assert len(calls) == 1 and job["salary_min"] is None
    for status, payload in [(429, {}), (503, {}), (403, {}), (200, {})]:
        with pytest.raises(RuntimeError):
            asyncio.run(run(status, payload))


def test_pay_detail_mixed_success_404_preserves_good_salary():
    def handler(request):
        return httpx.Response(404, json={}) if "/7337544?" in str(request.url) else httpx.Response(200, json={
            "pay_input_ranges": [{"min_cents": 10000000, "max_cents": 20000000, "currency_type": "USD"}]})
    jobs = [{"source_id": "greenhouse:stripe", "source_job_id": f"stripe-{n}", "salary_min": None, "salary_max": None}
            for n in [7337544, 8172510]]
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await enrich_greenhouse_pay_transparency(client, PerHostRateLimiter(), {"token": "stripe"}, jobs)
    warnings = asyncio.run(run())
    assert [w["source_job_id"] for w in warnings] == ["stripe-7337544"]
    assert jobs[0]["salary_min"] is None and jobs[1]["salary_min"] == 100000


def test_stripe_recovery_workflow_is_explicit_direct_no_expiry_and_not_a_cohort():
    from scripts.scraper import run_ingestion, engine
    path = Path(__file__).resolve().parents[2] / '.github/workflows/greenhouse-stripe-recovery.yml'
    text = path.read_text()
    assert 'schedule:' not in text
    assert '--source greenhouse:stripe --no-expire' in text
    assert '--cohort' not in text and '--expire)' not in text
    assert 'group: ingest-pipeline' in text and 'cancel-in-progress: false' in text
    assert 'WRITE STRIPE ONLY NO EXPIRY' in text
    assert 'ingest_report' not in text and 'watchdog_gate' not in text
    plan = run_ingestion.plan_sources(json.loads(Path(engine.DEFAULT_SEEDS_PATH).read_text()))
    selected = run_ingestion.select_sources(plan, {'greenhouse:stripe'}, None)
    assert len(selected) == 1 and selected[0]['id'] == 'greenhouse:stripe'
