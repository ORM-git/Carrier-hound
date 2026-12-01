import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", () => ({ politeFetchJson: vi.fn() }));
import { politeFetchJson } from "../../../../scripts/utils/polite-fetch";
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
