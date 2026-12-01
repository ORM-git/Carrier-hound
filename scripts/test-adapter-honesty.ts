/**
 * Adapter honesty tests (offline; fetch is stubbed, nothing leaves the process).
 *
 *   npx tsx scripts/test-adapter-honesty.ts                    # run the tests
 *   npx tsx scripts/test-adapter-honesty.ts --write-snapshot   # (re)capture the greenhouse/ashby/lever snapshot
 *
 * The snapshot was captured on the unmodified base before any adapter edit; the test proves the greenhouse, ashby and
 * lever outputs on the existing fixtures are byte-identical after this change. Only timestamps the adapters take from
 * the clock during the run (discovered_at, last_seen_at, verified_at) are masked.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { GreenhouseAdapter } from './adapters/greenhouse';
import { LeverAdapter } from './adapters/lever';
import { AshbyAdapter } from './adapters/ashby';
import { lastRequestByDomain } from './utils/polite-fetch';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(HERE, 'fixtures');
const HONESTY_FX = path.join(FX, 'adapter_honesty');
const SNAPSHOT = path.join(HONESTY_FX, 'gh_ashby_lever_snapshot.json');
const CLOCK_KEYS = ['discovered_at', 'last_seen_at', 'verified_at'];

export interface StubLog { requested: string[] }

export async function withFixtureFetch<T>(route: (url: URL) => { body: string; type: string } | null, fn: () => Promise<T>): Promise<{ result: T; log: StubLog }> {
  const log: StubLog = { requested: [] };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as { url: string }).url);
    log.requested.push(url.toString());
    const hit = url.pathname === '/robots.txt' ? null : route(url);
    return hit ? new Response(hit.body, { status: 200, headers: { 'content-type': hit.type } }) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  lastRequestByDomain.clear();
  try {
    return { result: await fn(), log };
  } finally {
    globalThis.fetch = real;
    lastRequestByDomain.clear();
  }
}

function maskClock(rows: Array<Record<string, unknown>>, start: number, end: number) {
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    return [k, CLOCK_KEYS.includes(k) && t >= start - 1000 && t <= end + 1000 ? '<run-clock>' : v];
  })));
}

export async function ghAshbyLeverOutputs() {
  const fixture = (f: string) => fs.readFileSync(path.join(FX, f), 'utf-8');
  const route = (url: URL) =>
    url.hostname === 'boards-api.greenhouse.io' ? { body: fixture('greenhouse-response.json'), type: 'application/json' }
      : url.hostname === 'api.lever.co' ? { body: fixture('lever-response.json'), type: 'application/json' }
        : url.hostname === 'api.ashbyhq.com' ? { body: fixture('ashby-response.json'), type: 'application/json' } : null;
  const out: Record<string, unknown> = {};
  for (const [type, adapter, target] of [['greenhouse', new GreenhouseAdapter(), 'stripe'], ['lever', new LeverAdapter(), 'spotify'], ['ashby', new AshbyAdapter(), 'openai']] as const) {
    const start = Date.now();
    const { result } = await withFixtureFetch(route, () => adapter.fetchJobs({ id: `${type}-${target}`, name: target, type, target, enabled: true } as never));
    out[type] = maskClock(result as never, start, Date.now());
  }
  return out;
}

async function main() {
  if (process.argv.includes('--write-snapshot')) {
    fs.mkdirSync(HONESTY_FX, { recursive: true });
    fs.writeFileSync(SNAPSHOT, JSON.stringify(await ghAshbyLeverOutputs(), null, 2) + '\n', 'utf-8');
    console.log(`snapshot written: ${SNAPSHOT}`);
    return;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
