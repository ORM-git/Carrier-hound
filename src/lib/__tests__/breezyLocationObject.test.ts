import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Breezy sends `location.state` as an OBJECT, not a string:
 *
 *   "location": { "city": "Toronto", "state": { "id": "ON", "name": "Ontario" },
 *                 "country": { "name": "Canada", "id": "CA" }, "name": "Toronto, ON" }
 *
 * The adapter declared it a string, put it in a parts array, and joined it, so 23,147 active rows
 * were stored as "Toronto, [object Object], Canada" (measured 14 Dec 2026; every one of them breezy).
 */

const BREEZY_JOB = {
  id: 'abc123',
  name: 'Full-Stack Engineer',
  type: { id: 'fullTime', name: 'Full-Time' },
  published_date: '2026-12-13T00:00:00.000Z',
  description: '<p>Build things</p>',
  location: {
    is_remote: false,
    city: 'Toronto',
    name: 'Toronto, ON',
    state: { id: 'ON', name: 'Ontario' },
    country: { name: 'Canada', id: 'CA' },
  },
};

async function loadBreezy() {
  vi.resetModules();
  // Non-literal path, as the other adapter tests do: run the real adapter without pulling
  // scripts/** into the app type-check.
  const path = "../../../scripts/adapters/breezy";
  return (await import(/* @vite-ignore */ path)) as any;
}

describe("breezy locations whose state is an object", () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it("flattens state and country instead of stringifying them", async () => {
    const polite = (await import(/* @vite-ignore */ "../../../scripts/utils/polite-fetch")) as any;
    polite.robotsCache.set('breezy.hr', []);
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : String(input?.url ?? input);
      polite.lastRequestByDomain.set(polite.getRegistrableDomain(new URL(url).hostname), 0);
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      return new Response(JSON.stringify([BREEZY_JOB]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    const { BreezyAdapter } = await loadBreezy();
    const jobs = await new BreezyAdapter().fetchJobs({ type: 'breezy', name: 'Mello', target: 'mello' } as any);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].location).toBe('Toronto, Ontario, Canada');
    expect(jobs[0].location).not.toContain('[object Object]');
    expect(jobs[0].country_code).toBe('CA');
  });
});
