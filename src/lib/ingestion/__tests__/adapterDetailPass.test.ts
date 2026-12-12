/**
 * Bounded detail pass for the adapters whose list payload carries no body: bamboohr, breezy, paylocity.
 * Three properties, and nothing else: it fetches only postings with no stored body, it stops at the cap
 * or the deadline and reports what is left as detailBacklog, and that backlog never touches completeness.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", () => ({ politeFetchJson: vi.fn(), politeFetchText: vi.fn() }));
import { politeFetchJson, politeFetchText } from "../../../../scripts/utils/polite-fetch";
import { BambooHRAdapter } from "../../../../scripts/adapters/bamboohr";
import { PaylocityAdapter } from "../../../../scripts/adapters/paylocity";
import type { FetchContext } from "../../../../scripts/adapters/types";
import { buildSourceRunEvidence } from "../sourceRunEvidence";

const json = (v: unknown) => (politeFetchJson as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(v);
const text = (v: string) => (politeFetchText as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(v);
const counts = () => ({
  json: (politeFetchJson as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
  text: (politeFetchText as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
});
const reset = () => {
  (politeFetchJson as unknown as ReturnType<typeof vi.fn>).mockReset();
  (politeFetchText as unknown as ReturnType<typeof vi.fn>).mockReset();
};
const bamboo = { type: "bamboohr", name: "UPIKE (BambooHR)", target: "upike" } as never;
const bambooList = (n: number) => ({ meta: { totalCount: n }, result: Array.from({ length: n }, (_, i) => ({ id: i + 1, jobOpeningName: `Job ${i + 1}` })) });

describe("bamboohr bounded detail pass", () => {
  it("fetches a body for every posting with none stored", async () => {
    reset();
    json(bambooList(10));
    for (let i = 0; i < 10; i++) text("<p>Body</p>");
    const ctx: FetchContext = { timeoutMs: 60_000, report: { pages: [], reportedTotal: null } };
    const jobs = await new BambooHRAdapter().fetchJobs(bamboo, ctx);
    expect(jobs).toHaveLength(10);
    expect(jobs.filter((j) => (j.description || "").length > 0)).toHaveLength(10);
    expect(counts().text).toBe(10);
    expect(ctx.report?.detailBacklog).toBe(0);
  });

  it("counts a failed detail as backlog, never as fetched", async () => {
    reset();
    json(bambooList(3));
    text("<p>Body</p>");
    (politeFetchText as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    text("<p>Body</p>");
    const ctx: FetchContext = { timeoutMs: 60_000, report: { pages: [], reportedTotal: null } };
    const jobs = await new BambooHRAdapter().fetchJobs(bamboo, ctx);
    expect(jobs.filter((j) => (j.description || "").length > 0)).toHaveLength(2);
    expect(ctx.report?.detailBacklog).toBe(1);
  });

  it("never refetches a posting whose body is already stored", async () => {
    reset();
    json(bambooList(3));
    text("<p>Only the third</p>");
    const known = new Map([
      ["upike-1", { description: "stored one", salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
      ["upike-2", { description: "stored two", salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }],
    ]);
    const ctx: FetchContext = { timeoutMs: 60_000, knownJobs: known as never, report: { pages: [], reportedTotal: null } };
    const jobs = await new BambooHRAdapter().fetchJobs(bamboo, ctx);
    expect(jobs.map((j) => j.description)).toEqual(["stored one", "stored two", "<p>Only the third</p>".replace(/<[^>]+>/g, "").trim() || "Only the third"]);
    expect(counts().text).toBe(1); // one fetch, for the one posting with no stored body
    expect(ctx.report?.detailBacklog).toBe(0);
  });

  it("stops at the cap and says how many are left", async () => {
    reset();
    json(bambooList(120));
    for (let i = 0; i < 50; i++) text("<p>Body</p>");
    const adapter = new BambooHRAdapter();
    adapter.maxDetailFetchesPerBoard = 50;
    const ctx: FetchContext = { timeoutMs: 600_000, report: { pages: [], reportedTotal: null } };
    await adapter.fetchJobs(bamboo, ctx);
    expect(counts().text).toBe(50);
    expect(ctx.report?.detailBacklog).toBe(70);
  });

  it("stops at the deadline before the cap", async () => {
    reset();
    json(bambooList(120));
    for (let i = 0; i < 5; i++) text("<p>Body</p>");
    let calls = 0;
    const ctx: FetchContext = { timeoutMs: 60_000, now: () => (calls++ < 6 ? 0 : 100_000), report: { pages: [], reportedTotal: null } };
    await new BambooHRAdapter().fetchJobs(bamboo, ctx);
    expect(counts().text).toBeLessThan(50);
    expect(ctx.report?.detailBacklog).toBeGreaterThan(0);
  });
});

describe("paylocity bounded detail pass", () => {
  it("fills the empty list Description from the detail page", async () => {
    reset();
    const guid = "ce35ef51-5752-4310-b3bc-cd8d405a1de1";
    const pageData = { Jobs: [{ JobId: 11, JobTitle: "A" }, { JobId: 12, JobTitle: "B" }] };
    text(`<html><script>window.pageData = ${JSON.stringify(pageData)};</script></html>`);
    text("<p>Body A</p>");
    text("<p>Body B</p>");
    const ctx: FetchContext = { timeoutMs: 60_000, report: { pages: [], reportedTotal: null } };
    const jobs = await new PaylocityAdapter().fetchJobs({ type: "paylocity", name: "Spatial Front", target: guid } as never, ctx);
    expect(jobs).toHaveLength(2);
    expect(jobs.every((j) => (j.description || "").length > 0)).toBe(true);
    expect(ctx.report?.detailBacklog).toBe(0);
  });
});

describe("detailBacklog in the evidence", () => {
  const base = { source: "bamboohr", board: "upike", startedAt: "2026-12-01T00:00:00Z", finishedAt: "2026-12-01T00:00:05Z" };
  const pages = [{ index: 0, status: "ok" as const, httpStatus: null, jobsReturned: 10 }];
  it("is carried when reported and absent when not", () => {
    const withBacklog = buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 10, mapped: 10 }, report: { pages, reportedTotal: 10, detailBacklog: 6 } });
    expect(withBacklog.detailBacklog).toBe(6);
    const without = buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 10, mapped: 10 }, report: { pages, reportedTotal: 10 } });
    expect("detailBacklog" in without).toBe(false);
  });
  it("does not change completeness: a complete list with a backlog is still complete", () => {
    const ev = buildSourceRunEvidence({ ...base, outcome: { ok: true, fetched: 10, mapped: 10 }, report: { pages, reportedTotal: 10, detailBacklog: 6 } });
    expect(ev.completeness).toEqual({ complete: true, reason: "all_pages_ok_total_matches" });
    expect(ev.detailBacklog).toBe(6);
  });
});
