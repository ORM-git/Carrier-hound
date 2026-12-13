import { describe, expect, it, vi } from "vitest";
import { collectArbeitnowPages } from "../../../../scripts/adapters/arbeitnow";
import page1 from "../../../../scripts/adapters/fixtures/arbeitnow-page1-20.json";
import page2 from "../../../../scripts/adapters/fixtures/arbeitnow-page2-20.json";

const page1Url = "https://www.arbeitnow.com/api/job-board-api";

const mockFetch = vi.hoisted(() => ({ pages: {} as Record<string, unknown> }));
vi.mock("../../../../scripts/utils/polite-fetch", () => ({
  politeFetchJson: async (url: string) => mockFetch.pages[url],
}));

describe("collectArbeitnowPages", () => {
  it("follows links.next and keeps every page's rows", async () => {
    const pages: Record<string, unknown> = { [page1Url]: page1, "https://www.arbeitnow.com/api/job-board-api?page=2": page2 };
    const rows = await collectArbeitnowPages(async (url: string) => pages[url] as never, page1Url);
    expect(rows).toHaveLength(page1.data.length + page2.data.length);
  });

  it("keeps what it has when a later page fails", async () => {
    const pages: Record<string, unknown> = { [page1Url]: page1, "https://www.arbeitnow.com/api/job-board-api?page=2": page2 };
    const rows = await collectArbeitnowPages(async (url: string) => {
      if (!(url in pages)) throw new Error("page 3 timeout");
      return pages[url] as never;
    }, page1Url);
    expect(rows).toHaveLength(page1.data.length + page2.data.length);
  });

  it("treats a 200 with an empty data array as the end of the feed", async () => {
    const rows = await collectArbeitnowPages(async (url: string) =>
      (url === page1Url ? page1 : { data: [], links: { next: "https://example.test/page3" } }) as never, page1Url);
    expect(rows).toHaveLength(page1.data.length);
  });

  it("stops when the feed points back at a page it already read", async () => {
    let calls = 0;
    const selfReferencing = { data: page1.data, links: { next: page1Url } };
    const rows = await collectArbeitnowPages(async () => {
      calls += 1;
      return selfReferencing as never;
    }, page1Url);
    expect(rows).toHaveLength(page1.data.length);
    expect(calls).toBe(1);
  });

  it("respects the page cap", async () => {
    let calls = 0;
    const rows = await collectArbeitnowPages(async (url: string) => {
      calls += 1;
      const n = Number(new URL(url).searchParams.get("page") ?? "1");
      return { data: page1.data, links: { next: `${page1Url}?page=${n + 1}` } } as never;
    }, page1Url, 3);
    expect(calls).toBe(3);
    expect(rows).toHaveLength(page1.data.length * 3);
  });
  it("throws when the first page fails, so a broken board is recorded as a failure", async () => {
    await expect(
      collectArbeitnowPages(async () => {
        throw new Error("page 1 timeout");
      }, page1Url)
    ).rejects.toThrow("page 1 timeout");
  });

  it("returns an empty list only when the feed itself answers with nothing", async () => {
    const rows = await collectArbeitnowPages(async () => ({ data: [], links: { next: null } }) as never, page1Url);
    expect(rows).toHaveLength(0);
  });
});

describe("ArbeitnowAdapter.fetchJobs", () => {
  it("keeps one row per slug when the pages overlap as the feed rotates", async () => {
    const job = (slug: string) => ({
      slug,
      company_name: "Acme Ltd",
      title: `Role ${slug}`,
      description: "Body",
      remote: true,
      url: `https://example.test/${slug}`,
    });
    const page2Url = "https://www.arbeitnow.com/api/job-board-api?page=2";
    mockFetch.pages = {
      [page1Url]: { data: [job("a"), job("b"), job("c")], links: { next: page2Url } },
      [page2Url]: { data: [job("c"), job("d")], links: { next: null } },
    };
    const { ArbeitnowAdapter } = await import("../../../../scripts/adapters/arbeitnow");
    const adapter = new ArbeitnowAdapter();
    const rows = await adapter.fetchJobs({ type: "arbeitnow" } as never);
    expect(rows).toHaveLength(4);
  });
});
