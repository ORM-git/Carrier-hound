"""Ashby pay reaches salary_min/salary_max from the board's components, not from its summary text.

Defect (27 Dec 2026): 1,289 active ashby rows carried a real pay range in salary_text - "$180K - $230K with Offers
Equity and Offers Commission" and the en-dash / k-suffix family - with salary_min and salary_max both null, and the
same rows were rewritten null on every run. Cause: fetch_ashby stored `compensationTierSummary` as display text and
read no component at all, while the board publishes the exact figures in
`compensation.compensationTiers[].components[]`.

Each case below is a cell: the first one reds if this path ever goes back to reading only the summary text, and the
last ones pin that a string with no stated range ("$0", "Competitive") stays null instead of being coerced.
"""

from __future__ import annotations

import asyncio

import httpx

from scripts.scraper.fetchers import _ashby_salary, fetch_ashby
from scripts.scraper.rate_limiter import PerHostRateLimiter


# The production shape: Ashby's own tier summary for a USD posting, boilerplate included.
PRODUCTION_SUMMARY = "$180K - $230K with Offers Equity and Offers Commission"


def _component(**overrides):
    component = {
        "compensationType": "Salary",
        "minValue": 180000,
        "maxValue": 230000,
        "currencyCode": "USD",
        "interval": "1 YEAR",
    }
    component.update(overrides)
    return component


def _compensation(*components, summary=None):
    comp = {"compensationTiers": [{"components": list(components)}]}
    if summary is not None:
        comp["compensationTierSummary"] = summary
    return comp


def test_ashby_pay_is_read_from_the_component_not_the_summary_text():
    salary = _ashby_salary(_compensation(_component(), summary=PRODUCTION_SUMMARY))
    assert (salary["salary_min"], salary["salary_max"]) == (180000, 230000)
    assert salary["currency"] == "USD"
    assert salary["salary_period"] == "yearly"
    assert salary["salary_period_stated"] is True
    # The board's own words stay as display text; the numbers never come from them.
    assert salary["salary_text"] == PRODUCTION_SUMMARY


def test_ashby_summary_text_alone_never_becomes_a_number():
    # "$0" is what a board with no pay range renders; the earlier text-only path would have had to parse it.
    for summary in (PRODUCTION_SUMMARY, "$0", "Competitive", "$120K - $160K • Offers Equity"):
        salary = _ashby_salary({"compensationTierSummary": summary})
        assert (salary["salary_min"], salary["salary_max"]) == (None, None), summary
        assert salary["salary_text"] == summary
        assert salary["salary_period"] is None
        assert salary["salary_period_stated"] is False


def test_ashby_first_tier_currency_wins():
    comp = {
        "compensationTiers": [
            {"components": [_component(minValue=114000, maxValue=158000, currencyCode="USD")]},
            {"components": [_component(minValue=98000, maxValue=124000, currencyCode="CAD")]},
        ],
        "compensationTierSummary": "$114K - $158K",
    }
    salary = _ashby_salary(comp)
    assert (salary["salary_min"], salary["salary_max"], salary["currency"]) == (114000, 158000, "USD")


def test_ashby_inverted_range_is_ordered():
    salary = _ashby_salary(_compensation(_component(minValue=230000, maxValue=180000)))
    assert (salary["salary_min"], salary["salary_max"]) == (180000, 230000)


def test_ashby_single_stated_figure_fills_both_bounds():
    salary = _ashby_salary(_compensation(_component(minValue=180000, maxValue=None)))
    assert (salary["salary_min"], salary["salary_max"]) == (180000, 180000)


def test_ashby_hourly_and_monthly_intervals_are_stated_periods():
    hourly = _ashby_salary(_compensation(_component(minValue=70, maxValue=90, interval="1 HOUR")))
    assert (hourly["salary_min"], hourly["salary_max"], hourly["salary_period"]) == (70, 90, "hourly")
    assert hourly["salary_period_stated"] is True

    monthly = _ashby_salary(_compensation(_component(minValue=8000, maxValue=10000, interval="1 MONTH")))
    assert (monthly["salary_min"], monthly["salary_max"], monthly["salary_period"]) == (8000, 10000, "monthly")
    assert monthly["salary_period_stated"] is True


def test_ashby_unmapped_interval_is_not_a_guessed_period():
    salary = _ashby_salary(_compensation(_component(interval="1 TIME")))
    assert (salary["salary_min"], salary["salary_max"]) == (180000, 230000)
    assert salary["salary_period"] is None
    assert salary["salary_period_stated"] is False


def test_ashby_non_salary_components_are_ignored():
    comp = _compensation(
        _component(compensationType="Equity", minValue=10000, maxValue=20000),
        summary="$180K - $230K with Offers Equity",
    )
    salary = _ashby_salary(comp)
    assert (salary["salary_min"], salary["salary_max"]) == (None, None)
    assert salary["salary_text"] == "$180K - $230K with Offers Equity"


def test_ashby_no_compensation_block_is_null():
    assert _ashby_salary({})["salary_min"] is None
    assert _ashby_salary(None)["salary_min"] is None


def test_fetch_ashby_writes_the_component_range_on_the_normalized_job():
    payload = {
        "jobs": [
            {
                "id": "job-1",
                "title": "Enterprise Account Executive",
                "jobUrl": "https://jobs.ashbyhq.com/acme/job-1",
                "location": "San Francisco",
                "publishedAt": "2026-12-20T00:00:00Z",
                "compensation": _compensation(_component(), summary=PRODUCTION_SUMMARY),
            }
        ]
    }

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    async def fetch():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await fetch_ashby(
                client,
                PerHostRateLimiter(default_rps=100),
                {"name": "Acme", "slug": "acme", "token": "acme"},
            )

    jobs = asyncio.run(fetch())
    assert len(jobs) == 1
    job = jobs[0]
    assert (job["salary_min"], job["salary_max"]) == (180000, 230000)
    assert job["currency"] == "USD"
    assert job["salary_period"] == "yearly"
    assert job["salary_text"] == PRODUCTION_SUMMARY
