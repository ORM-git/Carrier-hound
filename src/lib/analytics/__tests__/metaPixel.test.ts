// Unit tests for the Meta pixel facade, in the repo's default node environment with a stubbed
// window/document. What is worth locking down here is the wiring, not the network: with no id the
// module must do nothing at all, with an id it must inject one script and one init, every event
// must leave a trail a person can read, and the two conversion events must not double-count.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMetaPixelId,
  loadMetaPixel,
  metaTrack,
  metaTrackOnce,
  metaTrackPurchase,
  metaTrackSignup,
} from "@/lib/analytics/metaPixel";

const ENV = "NEXT_PUBLIC_META_PIXEL_ID";
const PIXEL_ID = "1234567890";

interface FakeScript {
  async?: boolean;
  src?: string;
  onload?: () => void;
  onerror?: () => void;
  setAttribute: (name: string, value: string) => void;
}

function installBrowser() {
  const scripts: FakeScript[] = [];
  const storage = new Map<string, string>();
  const htmlAttributes = new Map<string, string>();
  const document = {
    createElement: vi.fn(() => {
      const el: FakeScript = { setAttribute: () => {} };
      scripts.push(el);
      return el;
    }),
    getElementsByTagName: vi.fn(() => []),
    head: { appendChild: vi.fn() },
    documentElement: { setAttribute: (n: string, v: string) => htmlAttributes.set(n, v) },
  };
  const window: Record<string, unknown> = {
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    },
  };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  return { scripts, window, htmlAttributes, storage };
}

beforeEach(() => {
  delete process.env[ENV];
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env[ENV];
});

describe("metaPixel without an id", () => {
  it("is a total no-op: no script, no queue, no state", () => {
    const { scripts, window } = installBrowser();
    expect(getMetaPixelId()).toBe("");
    expect(loadMetaPixel()).toBe(false);
    expect(metaTrack("PageView")).toBe(false);
    expect(scripts).toHaveLength(0);
    expect(window.fbq).toBeUndefined();
    expect(window.__cmMetaPixel).toBeUndefined();
  });

  it("treats a value that is not a pixel id as unset", () => {
    process.env[ENV] = "PIXEL_ID_HERE";
    installBrowser();
    expect(getMetaPixelId()).toBe("");
    expect(metaTrack("PageView")).toBe(false);
  });
});

describe("metaPixel with an id", () => {
  beforeEach(() => {
    process.env[ENV] = PIXEL_ID;
  });

  it("injects the base script once, initialises once, and marks the document", () => {
    const { scripts, htmlAttributes } = installBrowser();
    expect(loadMetaPixel()).toBe(true);
    expect(loadMetaPixel()).toBe(true);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe("https://connect.facebook.net/en_US/fbevents.js");
    expect(scripts[0].async).toBe(true);
    expect(htmlAttributes.get("data-meta-pixel")).toBe(PIXEL_ID);
    const fbq = (window as any).fbq;
    const queued = (fbq.queue as unknown[][]).map((args) => args[0]);
    expect(queued).toEqual(["init"]);
  });

  it("queues each event on fbq and records it on the debug trail", () => {
    const { window } = installBrowser();
    expect(metaTrack("PageView")).toBe(true);
    expect(metaTrack("ViewContent", { content_name: "Pricing" })).toBe(true);
    const fbq = (window as any).fbq;
    // The queue also carries the lazy `init` from the first metaTrack, so read only the tracks.
    const tracked = (fbq.queue as unknown[][]).filter((args) => args[0] === "track").map((args) => args[1]);
    expect(tracked).toEqual(["PageView", "ViewContent"]);
    const state = (window as any).__cmMetaPixel;
    expect(state.events.map((e: { event: string }) => e.event)).toEqual(["PageView", "ViewContent"]);
  });

  it("fires a once-only event once per session key", () => {
    installBrowser();
    expect(metaTrackOnce("k", "CompleteRegistration")).toBe(true);
    expect(metaTrackOnce("k", "CompleteRegistration")).toBe(false);
  });

  it("counts one purchase per transaction even when verification retries", () => {
    const { window } = installBrowser();
    const purchase = { planCode: "weekly", amountMinor: 49900, currency: "INR", transactionId: "pay_123" };
    expect(metaTrackPurchase(purchase)).toBe(true);
    expect(metaTrackPurchase(purchase)).toBe(false);
    const state = (window as any).__cmMetaPixel;
    expect(state.events.filter((e: { event: string }) => e.event === "Purchase")).toHaveLength(1);
    expect(state.events[0].params).toMatchObject({ content_name: "weekly", value: 499, currency: "INR" });
  });

  it("keys signups by account, so two call sites cannot double-count one account", () => {
    installBrowser();
    expect(metaTrackSignup("user-1")).toBe(true);
    expect(metaTrackSignup("user-1")).toBe(false);
    expect(metaTrackSignup("user-2")).toBe(true);
  });
});
