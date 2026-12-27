// @vitest-environment jsdom
/**
 * The demo session is minted once per tour, not twice (main, 20 Dec 2026).
 *
 * The hook keys its session on the category it is about to tour. A fresh guest arrival carries no category, so the
 * first mint went out with `{}` - which the route answers by touring its own default, engineering - and then the page
 * settled the category to engineering, the key changed, and it minted again. Two POSTs to /api/jobs/demo/session,
 * 640ms apart and overlapping on the live build, for the same ten ids; the first result was discarded by the effect's
 * own cancel flag. Measured from the browser's resource entries: 1.33-1.70s of work, paid twice.
 *
 * The fix is one shared default-category constant, so an absent category and the resolved default are the same key.
 * What must not change is the case the key exists for: a category the guest actually picks still mints again and still
 * shows that category's rows. A dedupe that keyed only on "a session already exists" would put engineering rows under
 * a finance chip, which is wrong content rather than a slow page, so both halves are pinned here.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useDemoFeed } from "../useDemoFeed";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

const rowsFor = (category: string) => [
  { id: `${category}-1`, title: `${category} one`, company: "", location: "", salary: "", category, remote: true, type: "", country: "" },
];

let sessionBodies: Array<Record<string, unknown>> = [];

function stubFetch() {
  sessionBodies = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    if (url.includes("/api/jobs/demo/session")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sessionBodies.push(body);
      // The server's own rule: an absent category tours the default. The mock mirrors it so the two mints this test
      // exists for cannot be confused with two genuinely different categories.
      const key = typeof body.category === "string" ? body.category : "engineering";
      return { ok: true, status: 200, json: async () => ({ token: `tok-${key}`, ids: rowsFor(key).map((r) => r.id) }) } as unknown as Response;
    }
    const token = decodeURIComponent((url.match(/token=([^&]+)/) ?? [])[1] ?? "");
    const key = token.replace("tok-", "");
    return { ok: true, status: 200, json: async () => ({ jobs: rowsFor(key) }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function Harness({ category }: { category: string }) {
  const feed = useDemoFeed({ enabled: true, category, phase: "tour" });
  return <span data-testid="status">{feed.status}</span>;
}

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(stubFetch);
afterEach(cleanup);

describe("the demo session is minted once per tour", () => {
  it("does not mint again when the resolved category is the default", async () => {
    const { rerender } = render(<Harness category="" />);
    await settle();
    expect(sessionBodies).toEqual([{}]);

    // The page settles the category to the route's own default. Same tour, same rows, so no second mint.
    rerender(<Harness category="engineering" />);
    await settle();
    expect(sessionBodies).toEqual([{}]);
  });

  it("still mints when the guest picks a different category", async () => {
    const { rerender } = render(<Harness category="" />);
    await settle();
    expect(sessionBodies.length).toBe(1);

    rerender(<Harness category="finance" />);
    await settle();
    expect(sessionBodies.length).toBe(2);
    expect(sessionBodies.at(-1)).toEqual({ category: "finance" });
  });
});
