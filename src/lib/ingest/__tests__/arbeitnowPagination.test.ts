import { describe, expect, it } from "vitest";
import { collectArbeitnowPages } from "../../../../scripts/adapters/arbeitnow";
import page1 from "../../../../scripts/adapters/fixtures/arbeitnow-page1-20.json";
import page2 from "../../../../scripts/adapters/fixtures/arbeitnow-page2-20.json";

const page1Url = "https://www.arbeitnow.com/api/job-board-api";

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
});
