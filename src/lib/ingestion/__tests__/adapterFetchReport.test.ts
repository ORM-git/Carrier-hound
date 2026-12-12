import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", () => ({ politeFetchJson: vi.fn() }));
import { politeFetchJson } from "../../../../scripts/utils/polite-fetch";
import { SmartRecruitersAdapter } from "../../../../scripts/adapters/smartrecruiters";
import { GreenhouseAdapter } from "../../../../scripts/adapters/greenhouse";
import type { FetchContext } from "../../../../scripts/adapters/types";
import { buildSourceRunEvidence } from "../sourceRunEvidence";

const src = { type: "greenhouse", name: "Acme (Greenhouse)", target: "acme" } as never;
const job = (i: number, extra: object = {}) => ({ id: i, title: `T${i}`, absolute_url: `https://x/${i}`, location: { name: "Berlin" }, ...extra });
const mock = (v: unknown) => (politeFetchJson as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(v);
const base = { source: "greenhouse", board: "acme", startedAt: "2026-12-01T00:00:00Z", finishedAt: "2026-12-01T00:00:05Z" };

describe("greenhouse adapter fetch report (row 78)", () => {
  it("reports one ok page and the provider's meta.total", async () => {
    mock({ jobs: [job(1), job(2)], meta: { total: 2 } });
    const ctx: FetchContext = {};
    const jobs = await new GreenhouseAdapter().fetchJobs(src, ctx);
    expect(jobs).toHaveLength(2);
    expect(ctx.report).toEqual({ pages: [{ index: 0, status: "ok", httpStatus: null, jobsReturned: 2 }], reportedTotal: 2 });
  });
  it.each([[{ jobs: [job(1)] }], [{ jobs: [job(1)], meta: { total: 0 } }], [{ jobs: [job(1)], meta: { total: 1.5 } }], [{ jobs: [job(1)], meta: { total: "1" } }]])(
    "reports nothing without a positive integer total (%j)", async (body) => {
      mock(body);
      const ctx: FetchContext = {};
      await new GreenhouseAdapter().fetchJobs(src, ctx);
      expect(ctx.report).toBeUndefined();
    });
  it("works without a ctx (unchanged call shape)", async () => {
    mock({ jobs: [job(1)], meta: { total: 1 } });
    expect(await new GreenhouseAdapter().fetchJobs(src)).toHaveLength(1);
  });
});

describe("source run evidence with adapter report", () => {
  const rep = (total: number | null, returned: number) => ({ pages: [{ index: 0, status: "ok" as const, httpStatus: null, jobsReturned: returned }], reportedTotal: total });
  it("complete only when returned == mapped == provider total", () => {
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 5, mapped: 5 }, report: rep(5, 5) }).completeness).toEqual({ complete: true, reason: "all_pages_ok_total_matches" });
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 4, mapped: 4 }, report: rep(5, 5) }).completeness.complete).toBe(false);
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 5, mapped: 5 }, report: rep(6, 5) }).completeness.complete).toBe(false);
  });
  it("no adapter report stays incomplete (unchanged)", () => {
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 5, mapped: 5 } }).completeness.complete).toBe(false);
  });
  it("a failed run ignores any report", () => {
    const e = buildSourceRunEvidence({ ...base, outcome: { ok: false }, report: rep(5, 5) });
    expect(e.completeness.complete).toBe(false);
    expect(e.pages[0].status).toBe("error");
  });
  it("a capped run is never complete", () => {
    expect(buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 5, mapped: 5 }, report: rep(5, 5), capped: true }).completeness).toEqual({ complete: false, reason: "capped" });
  });
});

describe("smartrecruiters adapter fetch report (row 78)", () => {
  const sr = { type: "smartrecruiters", name: "Acme (SmartRecruiters)", target: "acme" } as never;
  const posting = (i: number) => ({ id: String(i), name: `T${i}`, releasedDate: "2026-11-30T00:00:00Z", location: { city: "Berlin", country: "de" } });
  const route = (pages: Record<string, unknown>) =>
    (politeFetchJson as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      const m = /offset=(\d+)/.exec(url);
      if (!m) return {}; // detail lookups: no extra data
      return pages[m[1]] ?? { content: [] };
    });
  const run = async (pages: Record<string, unknown>) => {
    route(pages);
    const a = new SmartRecruitersAdapter();
    a.maxDetailFetchesPerBoard = 0;
    const ctx: FetchContext = {};
    const jobs = await a.fetchJobs(sr, ctx);
    return { jobs, ctx };
  };
  it("multi-page fetch that collects totalFound reports every page and the total", async () => {
    const full = Array.from({ length: 100 }, (_, i) => posting(i));
    const { jobs, ctx } = await run({ "0": { totalFound: 101, content: full }, "100": { totalFound: 101, content: [posting(100)] } });
    expect(jobs).toHaveLength(101);
    expect(ctx.report).toEqual({ pages: [{ index: 0, status: "ok", httpStatus: null, jobsReturned: 100 }, { index: 1, status: "ok", httpStatus: null, jobsReturned: 1 }], reportedTotal: 101 });
  });
  it("a short or empty page before the counted total reports nothing", async () => {
    const { ctx } = await run({ "0": { totalFound: 5, content: [posting(1), posting(2)] } });
    expect(ctx.report).toBeUndefined();
  });
  it("a duplicate posting id hides behind a matching count and reports nothing", async () => {
    const { ctx } = await run({ "0": { totalFound: 3, content: [posting(1), posting(2), posting(2)] } });
    expect(ctx.report).toBeUndefined();
  });
  it("over-collection (more rows than totalFound) reports nothing", async () => {
    const { ctx } = await run({ "0": { totalFound: 2, content: [posting(1), posting(2), posting(3)] } });
    expect(ctx.report).toBeUndefined();
  });
  it("a posting without an id reports nothing", async () => {
    const { ctx } = await run({ "0": { totalFound: 2, content: [posting(1), { name: "no id" }] } });
    expect(ctx.report).toBeUndefined();
  });
  it("a page that echoes a different offset reports nothing", async () => {
    const full = Array.from({ length: 100 }, (_, i) => posting(i));
    const { ctx } = await run({ "0": { totalFound: 101, offset: 0, content: full }, "100": { totalFound: 101, offset: 99, content: [posting(100)] } });
    expect(ctx.report).toBeUndefined();
  });
  it("a board larger than 5,000 is paged to its total instead of stopping at the old 50-page cap", async () => {
    const total = 5937; // AECOM2's totalFound on 12 Dec 2026
    const pages: Record<string, unknown> = {};
    for (let off = 0; off < total; off += 100) {
      const n = Math.min(100, total - off);
      pages[String(off)] = { totalFound: total, content: Array.from({ length: n }, (_, i) => posting(off + i)) };
    }
    const { jobs, ctx } = await run(pages);
    expect(jobs).toHaveLength(total);
    expect(ctx.report?.reportedTotal).toBe(total);
    expect(ctx.report?.pages).toHaveLength(60); // 59 full pages and a 37-row tail, not 50
    expect(ctx.report?.pages.every((p) => p.status === "ok")).toBe(true);
  });
  it("a totalFound that cannot be reached stops at the absolute ceiling and reports an error page", async () => {
    const pages: Record<string, unknown> = {};
    for (let i = 0; i < 600; i++) {
      pages[String(i * 100)] = { totalFound: 1_000_000, content: Array.from({ length: 100 }, (_, k) => posting(i * 100 + k)) };
    }
    const { jobs, ctx } = await run(pages);
    expect(jobs).toHaveLength(50_000); // 500 pages, the ceiling
    const pagesOut = ctx.report?.pages ?? [];
    expect(pagesOut[pagesOut.length - 1].status).toBe("error");
    expect(pagesOut.filter((p) => p.status === "ok")).toHaveLength(500);
  });
  it("a board that runs out of wall clock before its total reports a timeout page, not an error page", async () => {
    const total = 5937;
    const pages: Record<string, unknown> = {};
    for (let off = 0; off < total; off += 100) {
      const n = Math.min(100, total - off);
      pages[String(off)] = { totalFound: total, content: Array.from({ length: n }, (_, i) => posting(off + i)) };
    }
    route(pages);
    const a = new SmartRecruitersAdapter();
    a.maxDetailFetchesPerBoard = 0;
    // A clock that jumps past 90% of the budget after ten pages: the deadline cuts the run, not the ceiling.
    let calls = 0;
    const ctx: FetchContext = { timeoutMs: 60_000, now: () => (calls++ < 10 ? 0 : 100_000) };
    const jobs = await a.fetchJobs(sr, ctx);
    expect(jobs.length).toBeLessThan(total);
    const pagesOut = ctx.report?.pages ?? [];
    expect(pagesOut[pagesOut.length - 1].status).toBe("timeout");
    expect(pagesOut.some((p) => p.status === "error")).toBe(false);
  });
  it("no numeric totalFound reports nothing", async () => {
    const { ctx } = await run({ "0": { content: [posting(1)] } });
    expect(ctx.report).toBeUndefined();
  });
});
