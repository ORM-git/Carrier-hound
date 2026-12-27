// @vitest-environment jsdom
/**
 * The demo's list keeps going (owner, 19 Dec: "List khatam nhi honi chyiye").
 *
 * The server contract is one thing; this is the half that turns it into a list. Two properties, and both are the kind
 * that fail silently: the next page is actually asked for, and what comes back is appended rather than swapped in - a
 * list that replaced its rows on every page would jump the reader back to the top mid-scroll, which is a worse failure
 * than ending.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useDemoFeed } from "../useDemoFeed";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

const row = (id: string) => ({ id, title: `Job ${id}`, company: "", location: "", salary: "", category: "engineering", remote: true, type: "", country: "" });

function stubFetch(
  pages: Array<{ jobs: any[]; nextCursor: string | null; hasMore: boolean }>,
  sample: any[] = [row("s1"), row("s2")],
  /** A different first page per category, so a case can tell one category's list from another's. */
  samplesByCategory: Record<string, any[]> = {}
) {
  const calls: string[] = [];
  let currentSample = sample;
  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/api/jobs/demo/session")) {
      const body = (() => {
        try {
          return JSON.parse(String(init?.body ?? "{}"));
        } catch {
          return {};
        }
      })();
      const rows = samplesByCategory[body?.category] ?? sample;
      currentSample = rows;
      return { ok: true, status: 200, json: async () => ({ token: "tok", ids: rows.map((r) => r.id) }) } as any;
    }
    if (url.includes("corpus=1") || url.includes("cursor=")) {
      const next = pages.shift();
      if (!next) return { ok: true, status: 200, json: async () => ({ jobs: [], nextCursor: null, hasMore: false }) } as any;
      return { ok: true, status: 200, json: async () => next } as any;
    }
    return { ok: true, status: 200, json: async () => ({ jobs: currentSample, corpus: true }) } as any;
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

let api: any = null;
function Probe() {
  const feed = useDemoFeed({ category: "engineering", phase: "tour", enabled: true });
  api = feed;
  return <div data-testid="rows">{feed.rows.map((r) => r.id).join(",")}</div>;
}

beforeEach(() => {
  api = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the demo list pages its corpus", () => {
  it("says there is more as soon as the sample's page is in, because the server said so", async () => {
    stubFetch([]);
    render(<Probe />);
    await waitFor(() => expect(api.status).toBe("ready"));
    expect(api.rows.map((r: any) => r.id)).toEqual(["s1", "s2"]);
    expect(api.hasMore).toBe(true);
  });

  it("appends the next page instead of replacing what is on screen", async () => {
    const { calls } = stubFetch([
      { jobs: [row("c1"), row("c2")], nextCursor: "cursor-1", hasMore: true },
      { jobs: [row("c3")], nextCursor: "cursor-2", hasMore: true },
    ]);
    render(<Probe />);
    await waitFor(() => expect(api.status).toBe("ready"));

    await act(async () => {
      api.loadMore();
    });
    await waitFor(() => expect(api.rows.map((r: any) => r.id)).toEqual(["s1", "s2", "c1", "c2"]));
    expect(calls.some((url) => url.includes("corpus=1"))).toBe(true);

    await act(async () => {
      api.loadMore();
    });
    await waitFor(() => expect(api.rows.map((r: any) => r.id)).toEqual(["s1", "s2", "c1", "c2", "c3"]));
    expect(calls.some((url) => url.includes("cursor=cursor-1"))).toBe(true);
    expect(api.hasMore).toBe(true);
  });

  it("stops asking only when the server says there is nothing left", async () => {
    stubFetch([{ jobs: [row("c1")], nextCursor: null, hasMore: false }]);
    render(<Probe />);
    await waitFor(() => expect(api.status).toBe("ready"));
    await act(async () => {
      api.loadMore();
    });
    await waitFor(() => expect(api.rows.map((r: any) => r.id)).toEqual(["s1", "s2", "c1"]));
    expect(api.hasMore).toBe(false);
  });

  it("treats a refusal as a refusal, not as the end of the list", async () => {
    // Main, 19 Dec, from the live walk: a 429 was treated as "the list is finished" - the tail vanished with no word, the
    // loading line stayed behind, and the reader was left on a page that looked broken. A refusal keeps the rows, stops
    // the walk, says so through `refused`, and does not retry by itself.
    const { fetchMock, calls } = stubFetch([]);
    render(<Probe />);
    await waitFor(() => expect(api.status).toBe("ready"));
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 429, json: async () => ({ error: "rate_limited", retryAfter: 9 }) }) as any);
    await act(async () => {
      api.loadMore();
    });
    await waitFor(() => expect(api.refused).toBe(true));
    expect(api.hasMore).toBe(false);
    expect(api.loadingMore).toBe(false);
    expect(api.rows.map((r: any) => r.id)).toEqual(["s1", "s2"]);
    expect(api.status).toBe("ready");
    // No automatic retry: the refusal is not a signal to try again in a loop.
    const after = calls.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.length).toBe(after);
  });

  it("clears the previous category's rows when the category changes, even after a refusal", async () => {
    // The live bug: switching category in the same page left the old category's cards under the new URL, labelled with
    // the chip the reader had just picked.
    const { fetchMock } = stubFetch([], [row("s1"), row("s2")], { sales: [row("x1")] });
    function CategoryProbe({ category }: { category: string }) {
      const feed = useDemoFeed({ category, phase: "tour", enabled: true });
      api = feed;
      return <div>{feed.rows.map((r) => r.id).join(",")}</div>;
    }
    const { rerender } = render(<CategoryProbe category="engineering" />);
    await waitFor(() => expect(api.status).toBe("ready"));
    // A page that is refused: the walk ends with the previous category's rows on screen.
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 429, json: async () => ({ error: "rate_limited" }) }) as any);
    await act(async () => {
      api.loadMore();
    });
    await waitFor(() => expect(api.refused).toBe(true));

    // Switching category must start a new list, not inherit the old one or its refusal.
    rerender(<CategoryProbe category="sales" />);
    await waitFor(() => expect(api.refused).toBe(false));
    await waitFor(() => expect(api.rows.map((r: any) => r.id)).toEqual(["x1"]));
  });
});
