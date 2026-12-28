"""Offline cohort-loop regression; transport mocked, fetcher boundary stubbed.
Run from repo root: python -m unittest discover -s <test-directory> -p test_workday_cumulative_429.py
"""
import ast
import os
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import Mock


import httpx




class WorkdayRateLimited(RuntimeError):
    retry_after = None




def load_loop():
    # The cohort loop is nested. Exercise its actual body, not a copy of its policy.
    path = Path(os.environ.get('WORKDAY_RUNNER_TEST_PATH', 'scripts/scraper/run_ingestion.py'))
    tree = ast.parse(path.read_text())
    loop, = [n for n in ast.walk(tree) if isinstance(n, ast.AsyncFunctionDef)
             and n.name == 'run_workday_boards']
    constants = [n for n in tree.body if isinstance(n, ast.Assign)
                 and any(isinstance(t, ast.Name) and t.id in {
                     'WORKDAY_STOP_AFTER_CONSECUTIVE_REFUSALS', 'WORKDAY_MIN_CUMULATIVE_429S'
                 } for t in n.targets)]
    wrapper = ast.parse('async def run():\n    wd_stopped = None\n    pass\n    reports = await run_workday_boards()\n    return reports, wd_stopped\n').body[0]
    wrapper.body[1] = loop
    module = ast.fix_missing_locations(ast.Module(body=[*constants, wrapper], type_ignores=[]))
    return compile(module, str(path), 'exec')






class TestWorkdayCumulative429(unittest.IsolatedAsyncioTestCase):
    async def replay(self, outcomes):
        ids = [f'workday:tenant{i}' for i in range(len(outcomes))]
        calls = []
        deferred = []
        def transport(request):
            calls.append(request.url.host)
            return httpx.Response(outcomes[len(calls)-1], json={})
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            async def fetch(client, limiter, seed, *, max_pages, metrics, start_offset):
                response = await client.post(f'https://{seed["tenant"]}.example.test/jobs')
                if response.status_code == 429:
                    metrics['error_class'] = 'rate_limited_429'
                    raise WorkdayRateLimited()
                if response.status_code != 200:
                    metrics['error_class'] = 'other'
                    raise RuntimeError('other failure')
                return []
            async def isolated(sid, kind, fn, **kwargs):
                try:
                    await fn()
                except Exception as exc:
                    return {'source': sid, 'completed': False, 'error': str(exc)}
                return {'source': sid, 'completed': True}
            schedule = SimpleNamespace(board_offset=lambda *a: 0,
                rate_limited_stop=lambda remaining: [{'source': s, 'reason': 'rate-limited stop'} for s in remaining],
                note_attempt=Mock(), record_progress=Mock(), record_attempt=Mock(), save_state=Mock())
            env = dict(Any=Any, time=time, datetime=datetime, timezone=timezone,
                wd_chosen=ids, wd_plan={s: {'seed': {'tenant': f'tenant{i}'}} for i,s in enumerate(ids)},
                wd_lim={'run_budget_seconds': 4800, 'max_pages': 1}, wd_deferred=deferred,
                wd_boards={}, wd_state_path=None, dry_run=False, client=client, limiter=None,
                workday_schedule=schedule, WorkdayRateLimited=WorkdayRateLimited,
                fetchers_mod=SimpleNamespace(get_workday_tenant_spacing_seconds=lambda: 60,
                    WORKDAY_MAX_BACKOFF_PER_PAGE_SECONDS=180,
                    new_workday_metrics=lambda: {'error_class': None, 'retry_after_seconds_seen': []}),
                fetch_workday_cxs=fetch, run_isolated_source=isolated,
                snap=lambda sid, fn: fn, note_source_fetch=lambda *a: None,
                WORKDAY_MEASURES=['error_class'])
            exec(load_loop(), env)
            reports, stop = await env['run']()
        self.assertEqual(len(reports), len(calls))
        self.assertEqual(schedule.record_attempt.call_count, sum(not r['completed'] for r in reports))
        self.assertEqual(schedule.note_attempt.call_count, sum(r['completed'] for r in reports))
        return calls, stop, deferred


    async def test_run_a_completion_does_not_erase_refusals(self):
        calls, stop, deferred = await self.replay([200,200,200,429,200]+[429]*7)
        self.assertEqual(len(calls), 8)
        self.assertEqual(stop['terminal_429s'], 4)
        self.assertEqual(stop['completed'], 4)
        self.assertEqual(stop['consecutive_incomplete'], 3)
        self.assertEqual(stop['deferred'], 4)
        self.assertEqual(len(deferred), 4)


    async def test_all_refused(self):
        calls, stop, deferred = await self.replay([429]*12)
        self.assertEqual(len(calls), 4)
        self.assertEqual(len(deferred), 8)


    async def test_isolated_refusals(self):
        calls, stop, deferred = await self.replay([429,200,200]*4)
        self.assertEqual(len(calls), 12)
        self.assertIsNone(stop)
        self.assertFalse(deferred)


    async def test_existing_failure_ceiling(self):
        calls, stop, deferred = await self.replay([500]*12)
        self.assertEqual(len(calls), 8)
        self.assertEqual(len(deferred), 4)




if __name__ == '__main__':
    unittest.main()
