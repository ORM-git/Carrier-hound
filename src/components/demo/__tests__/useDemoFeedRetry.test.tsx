// @vitest-environment jsdom
/**
 * The demo's first load retries once by itself, and only the demo being off leads to sign-up (row 269, 1 Jan 2027).
 *
 * The page turns `unavailable` into a push to /signup, and every other failure into a line with a Try again button. So
 * these cells pin the status: a reader whose connection dropped must never read as `unavailable`.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { DEMO_RETRY_DELAY_MS, useDemoFeed, type DemoFeed } from "../useDemoFeed";
import type { DemoPhase } from "@/lib/demo/demoFunnel";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

type Answer = { status: number; body: unknown } | "network-error";
const MINTED: Answer = { status: 200, body: { token: "tok", ids: ["a"] } };
const ROWS: Answer = { status: 200, body: { jobs: [{ id: "a", title: "One" }] } };
const DEMO_OFF: Answer = { status: 404, body: { error: "not_found" } };
const SLOW: Answer = { status: 503, body: { error: "demo_slow", retryable: true } };

let mints: Answer[] = [];
let reads: Answer[] = [];
let calls: string[] = [];
let api: DemoFeed;

/** Each list is played in order, and its last answer repeats. */
function answer(list: Answer[]): Response {
  const next = list.length > 1 ? list.shift()! : list[0];
  if (next === "network-error") throw new TypeError("Failed to fetch");
  return { ok: next.status < 400, status: next.status, json: async () => next.body } as unknown as Response;
}

function Harness({ phase = "tour" as DemoPhase }) {
  api = useDemoFeed({ enabled: true, category: "engineering", phase });
  return <span>{api.status}</span>;
}

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  mints = [MINTED];
  reads = [ROWS];
  calls = [];
  globalThis.fetch = (async (input: unknown) => {
    const mint = String(input).includes("/api/jobs/demo/session");
    calls.push(mint ? "mint" : "read");
    return answer(mint ? mints : reads);
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the one automatic retry", () => {
  it.each([["a 503", SLOW], ["a dropped connection", "network-error" as Answer]])(
    "%s on the session is asked again, and the demo loads without a press",
    async (_name, first) => {
      mints = [first, MINTED];
      render(<Harness />);
      await advance(DEMO_RETRY_DELAY_MS - 1);
      expect(calls).toEqual(["mint"]);
      expect(api.status).toBe("loading");
      await advance(1);
      expect(calls).toEqual(["mint", "mint", "read"]);
      expect(api.status).toBe("ready");
      expect(api.rows).toHaveLength(1);
    }
  );

  it.each([["a 503", SLOW], ["a dropped connection", "network-error" as Answer]])(
    "%s on the rows is asked again without a second session",
    async (_name, first) => {
      reads = [first, ROWS];
      render(<Harness />);
      await advance(DEMO_RETRY_DELAY_MS);
      expect(calls).toEqual(["mint", "read", "read"]);
      expect(api.status).toBe("ready");
    }
  );

  it("retries once and no more, then the line's own button works", async () => {
    mints = [SLOW];
    render(<Harness />);
    await advance(DEMO_RETRY_DELAY_MS * 20);
    expect(calls).toEqual(["mint", "mint"]);
    expect(api.status).toBe("error");

    mints = [MINTED];
    act(() => api.retry());
    await advance(0);
    expect(api.status).toBe("ready");
  });

  it("never retries a rate limit", async () => {
    mints = [{ status: 429, body: { error: "rate_limited", retryAfter: 60 } }];
    render(<Harness />);
    await advance(DEMO_RETRY_DELAY_MS * 20);
    expect(calls).toEqual(["mint"]);
    expect(api.status).toBe("rate_limited");
  });

  it("asks nothing more once the page has gone", async () => {
    mints = [SLOW];
    const view = render(<Harness />);
    await advance(0);
    view.unmount();
    await advance(DEMO_RETRY_DELAY_MS * 20);
    expect(calls).toEqual(["mint"]);
  });
});

describe("only the demo being off reads as unavailable, which is what leads to sign-up", () => {
  it("the session's 404 not_found does", async () => {
    mints = [DEMO_OFF];
    render(<Harness />);
    await advance(0);
    expect(api.status).toBe("unavailable");
  });

  it("the rows' 404 not_found does", async () => {
    reads = [DEMO_OFF];
    render(<Harness />);
    await advance(0);
    expect(api.status).toBe("unavailable");
  });

  const notOff: Array<[string, Answer]> = [
    ["a dropped connection", "network-error"],
    ["a 500", { status: 500, body: { error: "query_failed" } }],
    ["a 503", SLOW],
    ["a 502 with no JSON body", { status: 502, body: null }],
    ["an expired token", { status: 401, body: { error: "invalid_token" } }],
    ["a 404 that another layer wrote", { status: 404, body: null }],
  ];
  for (const phase of ["tour", "post_pricing"] as DemoPhase[]) {
    it.each(notOff)(`%s on the rows is an error, in ${phase}`, async (_name, failure) => {
      reads = [failure];
      render(<Harness phase={phase} />);
      await advance(DEMO_RETRY_DELAY_MS);
      expect(api.status).toBe("error");
    });
  }

  it.each([["a dropped connection", "network-error" as Answer], ["a 404 that another layer wrote", { status: 404, body: null } as Answer], ["a 200 with no token", { status: 200, body: {} } as Answer]])(
    "%s on the session is an error",
    async (_name, failure) => {
      mints = [failure];
      render(<Harness />);
      await advance(DEMO_RETRY_DELAY_MS);
      expect(api.status).toBe("error");
    }
  );

  it("after an expired token, Try again asks for a new session", async () => {
    reads = [{ status: 401, body: { error: "invalid_token" } }, ROWS];
    render(<Harness />);
    await advance(0);
    expect(api.status).toBe("error");
    act(() => api.retry());
    await advance(0);
    expect(calls).toEqual(["mint", "read", "mint", "read"]);
    expect(api.status).toBe("ready");
  });
});
