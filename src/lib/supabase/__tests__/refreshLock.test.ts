// @vitest-environment jsdom
/**
 * The cross-tab refresh lock, driven against a fake Web Locks implementation that follows the spec: a request is
 * queued behind a held lock, granted when the holder releases, and rejected without running its callback when its
 * signal aborts.
 *
 * Two defects measured 18 Dec against this shape, both with rotating refresh tokens in mind:
 *   - a refresh slower than the acquire timeout ran TWICE (the timed-out path ran the work unlocked, then the queued
 *     request was granted and ran it again), and the second run can be the one that spends the token;
 *   - one hung refresh wedged every later caller - not an error and not a timeout, they simply never ran.
 *
 * Neither is visible in the app without a second tab and a slow refresh, which is why they are pinned here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ssr = vi.hoisted(() => ({ options: null as any }));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (_url: string, _key: string, options: any) => {
    ssr.options = options;
    return { auth: {} };
  },
}));
const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

type Req = {
  name: string;
  cb: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  aborted: boolean;
};

class FakeLocks {
  private held = new Set<string>();
  private queue: Req[] = [];
  /** Every callback that actually ran, in order: the count is the whole point of two of these cases. */
  runs: string[] = [];
  request(name: string, a: unknown, b?: unknown): Promise<unknown> {
    const cb = (typeof a === "function" ? a : b) as () => Promise<unknown>;
    const options = (typeof a === "function" ? {} : (a ?? {})) as { signal?: AbortSignal };
    return new Promise((resolve, reject) => {
      const req: Req = { name, cb, resolve, reject, aborted: false };
      if (options.signal?.aborted) {
        reject(new Error("AbortError"));
        return;
      }
      options.signal?.addEventListener("abort", () => {
        req.aborted = true;
        this.queue = this.queue.filter((q) => q !== req);
        reject(new Error("AbortError"));
      });
      this.queue.push(req);
      this.pump();
    });
  }
  private pump() {
    for (const req of [...this.queue]) {
      if (this.held.has(req.name) || req.aborted) continue;
      this.queue = this.queue.filter((q) => q !== req);
      this.held.add(req.name);
      this.runs.push(req.name);
      Promise.resolve()
        .then(() => req.cb())
        .then(
          (value) => {
            this.held.delete(req.name);
            req.resolve(value);
            this.pump();
          },
          (error) => {
            this.held.delete(req.name);
            req.reject(error);
            this.pump();
          }
        );
    }
  }
}

let locks: FakeLocks;

/** The lock the browser client actually installs, reached the way GoTrueClient reaches it. */
async function installedLock(): Promise<<T>(name: string, acquireTimeoutMs: number | undefined, fn: () => Promise<T>) => Promise<T>> {
  const { createClient } = await import("@/lib/supabase/client");
  createClient();
  return ssr.options.auth.lock;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  ph.phCapture.mockReset();
  locks = new FakeLocks();
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  delete (globalThis as any).__mockSupabaseClient;
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  vi.resetModules();
});

describe("the cross-tab refresh lock", () => {
  it("runs the work once when the holder outlasts the caller's bound", async () => {
    const lock = await installedLock();
    let releaseHolder: () => void = () => {};
    // Another tab is refreshing, and it is slower than our acquire timeout.
    void locks.request("cm-refresh", () => new Promise((resolve) => { releaseHolder = () => resolve("held"); }));
    let runs = 0;
    const mine = lock("cm-refresh", 50, async () => {
      runs += 1;
      return "mine";
    });
    await vi.advanceTimersByTimeAsync(60);
    expect(await mine).toBe("mine");
    expect(runs).toBe(1);
    // The holder finishes: without the abort the queued request would now be granted and run the work a second time.
    releaseHolder();
    await vi.advanceTimersByTimeAsync(10);
    expect(runs).toBe(1);
    // Only the holder ever took the lock: our request was aborted, so the work ran exactly once, unlocked, and
    // never again under a lock granted after the fact.
    expect(locks.runs).toHaveLength(1);
  });

  it("does not wedge a later caller behind a refresh that never finishes", async () => {
    const lock = await installedLock();
    void locks.request("cm-refresh", () => new Promise(() => {})); // the first caller hangs holding the lock
    const second = lock("cm-refresh", 50, async () => "second");
    await vi.advanceTimersByTimeAsync(60);
    expect(await second).toBe("second");
  });

  it("bounds a caller that passes no acquire timeout at all", async () => {
    const lock = await installedLock();
    void locks.request("cm-refresh", () => new Promise(() => {}));
    const { LOCK_ACQUIRE_FALLBACK_MS } = await import("@/lib/supabase/client");
    let settled = false;
    const second = lock("cm-refresh", undefined, async () => "second");
    void second.then(() => { settled = true; });
    // It waits the fallback bound rather than racing through at once - an unbounded wait and no wait at all are both
    // wrong, and only the timing tells them apart.
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(LOCK_ACQUIRE_FALLBACK_MS);
    expect(await second).toBe("second");
  });

  it("takes the lock when it is free, and runs the work under it", async () => {
    const lock = await installedLock();
    const value = await lock("cm-refresh", 50, async () => "under-lock");
    expect(value).toBe("under-lock");
    expect(ph.phCapture).not.toHaveBeenCalled();
  });

  it("records the timeout, and the late run if the lock was granted anyway", async () => {
    const lock = await installedLock();
    let releaseHolder: () => void = () => {};
    void locks.request("cm-refresh", () => new Promise((resolve) => { releaseHolder = () => resolve("held"); }));
    const mine = lock("cm-refresh", 50, async () => "mine");
    await vi.advanceTimersByTimeAsync(60);
    await mine;
    expect(ph.phCapture).toHaveBeenCalledWith("supabase_lock_timeout", { lock: "cm-refresh" });
    // Aborted, so no second run and no late-run report.
    releaseHolder();
    await vi.advanceTimersByTimeAsync(10);
    expect(ph.phCapture.mock.calls.filter(([e]) => e === "supabase_lock_ran_after_timeout")).toHaveLength(0);
  });
});
