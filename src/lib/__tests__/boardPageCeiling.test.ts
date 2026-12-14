import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The 5,000-posting ceiling, and what an adapter is allowed to say when it stops.
 *
 * Three adapters paginated to a hard 50 pages of 100 and then stopped as if the board had ended.
 * smartrecruiters reported nothing at all when the cap cut it (so the board was neither certified nor
 * named), lever never reported anything on any board, and rippling reported an error page but could
 * not reach page 51 whatever the provider's totalPages said.
 */

type Page = Record<string, any>;

const LEVER_PAGE = (page: number) =>
  Array.from({ length: 100 }, (_, i) => ({
    id: `lever-${page}-${i}`,
    text: `Role ${page}-${i}`,
    applyUrl: `https://jobs.lever.co/acme/lever-${page}-${i}`,
    hostedUrl: `https://jobs.lever.co/acme/lever-${page}-${i}`,
    categories: { location: 'Remote', team: 'Engineering', commitment: 'Full-time' },
  }));

const SR_PAGE = (offset: number, count: number, total: number) => ({
  offset,
  limit: 100,
  totalFound: total,
  content: Array.from({ length: count }, (_, i) => ({
    id: `sr-${offset + i}`,
    name: `Role ${offset + i}`,
    company: { identifier: 'acme', name: 'Acme' },
    location: { city: 'Remote', country: 'us' },
    releasedDate: '2026-12-01T00:00:00Z',
  })),
});

/**
 * Load the adapter and the polite-fetch module it imports in the SAME module generation. A separate
 * import would give the stub a different pacing map than the one the adapter waits on, and a 120-page
 * test would then take two minutes of real 1s-per-domain sleeps.
 */
async function load(name: string) {
  vi.resetModules();
  // Non-literal path, as the company-resolution test does: run the real adapter without pulling
  // scripts/** into the app type-check.
  const polite = (await import(/* @vite-ignore */ "../../../scripts/utils/polite-fetch")) as any;
  const mod = (await import(/* @vite-ignore */ `../../../scripts/adapters/${name}`)) as any;
  polite.robotsCache.set('lever.co', []);
  polite.robotsCache.set('smartrecruiters.com', []);
  return { mod, polite };
}

/** Stub fetch and stop the 1s-per-domain pacing from making a 120-page test take two minutes. */
function stubFetch(polite: any, handler: (url: string) => any) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input?.url ?? input);
    calls.push(url);
    // The stub answers instantly, so clear the pacing clock each time rather than sleeping a second.
    polite.lastRequestByDomain.set(polite.getRegistrableDomain(new URL(url).hostname), 0);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    return new Response(JSON.stringify(handler(url)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as any;
  return calls;
}

describe("a board larger than 5,000 postings", () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it("reads every page the provider counts, and the ceiling is an absolute one", async () => {
    const { mod } = await load('pagination');
    const { boardPageCeiling, MAX_BOARD_PAGES } = mod;

    // A provider that states its total gets exactly the pages that total needs.
    expect(boardPageCeiling(12_000, 100)).toBe(120);
    expect(boardPageCeiling(250, 100)).toBe(3);
    // Above the absolute ceiling the answer is the ceiling, not the total: a lying total cannot
    // turn one board into an unbounded read.
    expect(boardPageCeiling(40_000, 100)).toBe(MAX_BOARD_PAGES);
    // A provider with no total gets the ceiling, which is what lever has always had and all it can have.
    expect(boardPageCeiling(null, 100)).toBe(MAX_BOARD_PAGES);
    expect(MAX_BOARD_PAGES).toBeGreaterThanOrEqual(100);
  });

  it("lever keeps reading past page 50 instead of calling a 6,000-posting board complete", async () => {
    const { mod, polite } = await load('lever');
    const { LeverAdapter } = mod;
    const calls = stubFetch(polite, (url) => {
      const skip = Number(new URL(url).searchParams.get('skip') ?? 0);
      const page = Math.floor(skip / 100);
      return page < 60 ? LEVER_PAGE(page) : [];
    });
    const ctx: any = {};
    const jobs = await new LeverAdapter().fetchJobs({ type: 'lever', name: 'Acme', target: 'acme' } as any, ctx);

    expect(jobs.length).toBe(6_000);
    // 61 requests: lever publishes no total, so the only way to learn the board ended is to ask for the
    // page after the last one and get an empty array back.
    expect(calls.filter((u) => u.includes('/v0/postings/')).length).toBe(61);
    // Every page it read is on the record, so the evidence layer can judge the board.
    expect(ctx.report.pages.length).toBe(60);
    expect(ctx.report.pages.every((p: Page) => p.status === 'ok')).toBe(true);
  });

  it("smartrecruiters derives its page count from totalFound, not from a fixed 50", async () => {
    const { mod, polite } = await load('smartrecruiters');
    const { SmartRecruitersAdapter } = mod;
    const calls = stubFetch(polite, (url) => {
      if (url.includes('/postings?')) {
        const offset = Number(new URL(url).searchParams.get('offset') ?? 0);
        return SR_PAGE(offset, Math.min(100, 12_000 - offset), 12_000);
      }
      return { id: 'detail', jobAd: { sections: {} } };
    });
    const adapter = new SmartRecruitersAdapter();
    const ctx: any = { timeoutMs: 5_000 };
    const jobs = await adapter.fetchJobs({ type: 'smartrecruiters', name: 'Acme', target: 'acme' } as any, ctx);

    expect(jobs.length).toBe(12_000);
    const listCalls = calls.filter((u) => u.includes('/postings?'));
    expect(listCalls.length).toBe(120);
    // The provider's own total is on the record, and every page it read is a page it read.
    expect(ctx.report.reportedTotal).toBe(12_000);
    expect(ctx.report.pages.length).toBe(120);
  });
});
