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

function stubFetch(pages: Array<{ jobs: any[]; nextCursor: string | null; hasMore: boolean }>, sample: any[] = [row("s1"), row("s2")]) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (input: any) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/api/jobs/demo/session")) {
      return { ok: true, status: 200, json: async () => ({ token: "tok", ids: ["s1", "s2"] }) } as any;
    }
    if (url.includes("corpus=1") || url.includes("cursor=")) {
      const next = pages.shift();
      if (!next) return { ok: true, status: 200, json: async () => ({ jobs: [], nextCursor: null, hasMore: false }) } as any;
      return { ok: true, status: 200, json: async () => next } as any;
    }
    return { ok: true, status: 200, json: async () => ({ jobs: sample, corpus: true }) } as any;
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

  it("keeps the rows it has when a page is refused, rather than emptying the list", async () => {
    const { fetchMock } = stubFetch([]);
    render(<Probe />);
    await waitFor(() => expect(api.status).toBe("ready"));
    fetchMock.mockImplementationOnce(async () => ({ ok: false, status: 429, json: async () => ({ error: "rate_limited" }) }) as any);
    await act(async () => {
      api.loadMore();
    });
    await waitFor(() => expect(api.hasMore).toBe(false));
    expect(api.rows.map((r: any) => r.id)).toEqual(["s1", "s2"]);
    expect(api.status).toBe("ready");
  });
});
