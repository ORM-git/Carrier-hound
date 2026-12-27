"""Workday scale settings: honest bot User-Agent, env-driven pages per board (default stays 1). Offline."""

from __future__ import annotations

import asyncio
import os
import unittest
from unittest.mock import patch

import httpx

from scripts.scraper import fetchers, rate_limiter, workday_schedule
from scripts.scraper.test_workday_isolation import SEEDS, ok_page

SEED = SEEDS["layer2_enterprise_json"]["workday_cxs"][0]


class WorkdayScaleTests(unittest.TestCase):
    def setUp(self):
        fetchers._WORKDAY_COOLDOWN_UNTIL.clear()
        fetchers._WORKDAY_TENANT_NEXT.clear()
        fetchers._WORKDAY_LAST_TENANT_START = 0.0
        self.addCleanup(fetchers._WORKDAY_COOLDOWN_UNTIL.clear)

    def test_request_uses_honest_bot_user_agent(self):
        seen: list[str] = []

        def handle(req: httpx.Request) -> httpx.Response:
            seen.append(req.headers.get("user-agent", ""))
            return ok_page(req)

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
                return await fetchers.fetch_workday_cxs(client, rate_limiter.PerHostRateLimiter(1000.0, 1000.0), SEED,
                                                        max_pages=1, polite_delay=0.0)
        async def no_sleep(_s):
            return None

        with patch.object(fetchers.asyncio, "sleep", no_sleep):
            asyncio.run(run())
        self.assertTrue(seen)
        for ua in seen:
            self.assertTrue(ua.startswith("CareerMonkeBot/"), ua)
            self.assertNotIn("Mozilla", ua)

    def test_max_pages_default_is_one_and_env_is_clamped(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("WORKDAY_MAX_PAGES_PER_BOARD", None)
            self.assertEqual(workday_schedule.limits()["max_pages"], 1)
        for raw, want in (("5", 5), ("0", 1), ("999", 25), ("x", 1)):
            with patch.dict(os.environ, {"WORKDAY_MAX_PAGES_PER_BOARD": raw}):
                self.assertEqual(workday_schedule.limits()["max_pages"], want, raw)

    def test_every_seeded_tenant_has_required_fields_and_unique_slug(self):
        wd = SEEDS["layer2_enterprise_json"]["workday_cxs"]
        slugs = [w["slug"] for w in wd]
        self.assertEqual(len(slugs), len(set(slugs)))
        for w in wd:
            for k in ("slug", "name", "tenant", "wd_cluster", "site"):
                self.assertTrue(w.get(k), (w.get("slug"), k))
            self.assertRegex(w["wd_cluster"], r"^wd\d+$")


if __name__ == "__main__":
    unittest.main()
