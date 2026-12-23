import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", () => ({
  politeFetch: vi.fn(),
  politeFetchJson: vi.fn(),
  politeFetchText: vi.fn(),
}));
import { politeFetchJson } from "../../../../scripts/utils/polite-fetch";
import { BambooHRAdapter } from "../../../../scripts/adapters/bamboohr";
import { SmartRecruitersAdapter } from "../../../../scripts/adapters/smartrecruiters";
import type { FetchContext, KnownJob } from "../../../../scripts/adapters/types";
import { boardsForFire } from "../../ingest/backfillSourceOrder";

const json = politeFetchJson as unknown as ReturnType<typeof vi.fn>;
const known = (description: string): KnownJob => ({
  description, salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
});
const requested = (pattern: RegExp) => json.mock.calls.map(([url]) => pattern.exec(String(url))?.[1]).filter(Boolean);

beforeEach(() => {
  json.mockReset();
});

describe("detailOnly keeps the backfill's detail requests on rows it can fill", () => {
  it("bamboohr asks only for the stored row without a body", async () => {
    const list = ["1", "2", "3"].map((id) => ({ id, jobOpeningName: `Role ${id}` }));
    json.mockImplementation(async (url: string) =>
      url.endsWith("/careers/list") ? { meta: { totalCount: 3 }, result: list } : { result: { jobOpening: { description: "x".repeat(600) } } });
    const source = { type: "bamboohr", name: "Acme", target: "acme" } as never;
    const detail = /careers\/(\d+)\/detail/;

    await new BambooHRAdapter().fetchJobs(source, { detailOnly: new Set(["acme-2"]) } as FetchContext);
    expect(requested(detail)).toEqual(["2"]);

    json.mockClear();
    await new BambooHRAdapter().fetchJobs(source, {});
    expect(requested(detail)).toEqual(["1", "2", "3"]); // the hourly ingest sets nothing and is unchanged
  });

  it("smartrecruiters does not refetch a stub row the backfill will not overwrite", async () => {
    const content = ["1", "2", "3"].map((id) => ({
      id, name: `T${id}`, releasedDate: "2026-11-30T00:00:00Z", location: { city: "Berlin", country: "de" },
    }));
    json.mockImplementation(async (url: string) =>
      /postings\/\d+$/.test(url) ? { id: /(\d+)$/.exec(url)![1], jobAd: { sections: {} } } : { totalFound: 3, content });
    const ctx: FetchContext = {
      knownJobs: new Map([["budgetco-1", known("T1 at BudgetCo")]]),
      detailOnly: new Set(["budgetco-3"]),
    };
    await new SmartRecruitersAdapter().fetchJobs({ type: "smartrecruiters", name: "BudgetCo", target: "budgetco" } as never, ctx);
    expect(requested(/postings\/(\d+)$/)).toEqual(["3"]);
  });
});

describe("boardsForFire", () => {
  const boards = Array.from({ length: 432 }, (_, i) => i);
  const hour = 60 * 60 * 1000;
  const now = Date.parse("2026-12-22T00:40:00Z");

  it("keeps every board exactly once, in a rotated order", () => {
    const order = boardsForFire(boards, now);
    expect([...order].sort((a, b) => a - b)).toEqual(boards);
    expect(order.slice(1).filter((b, i) => b !== (order[i] + 1) % boards.length)).toEqual([]);
  });

  it.each([3, 6, 24])("opens boards all over the list when fires are %i hours apart", (gap) => {
    const starts = Array.from({ length: 40 }, (_, i) => boardsForFire(boards, now + i * gap * hour)[0]);
    const tenths = new Set(starts.map((s) => Math.floor((s / boards.length) * 10)));
    expect(tenths.size).toBe(10);
  });

  it("handles an empty and a one-board source", () => {
    expect(boardsForFire([], now)).toEqual([]);
    expect(boardsForFire(["a"], now)).toEqual(["a"]);
  });
});
