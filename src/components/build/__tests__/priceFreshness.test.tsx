// @vitest-environment jsdom
// 31 Dec 2026: the prices are compiled into /pricing, so a page left open across a deploy shows the old number. Held
// here: an open page finds out by itself, a press on Buy finds out before any payment opens, and no look reloads the
// page under an open payment or typed text.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({ opened: [] as string[], pathname: "/pricing" }));
vi.mock("next/navigation", () => ({ usePathname: () => h.pathname }));
vi.mock("@/lib/analytics/posthog", async (importOriginal) => ({ ...(await importOriginal<any>()), getBuildId: () => "old" }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: "u-1", email: "r@example.invalid" } } } }), getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock("@/lib/billing/razorpay", () => ({
  openRazorpayCheckout: async () => { h.opened.push("order"); },
  openRazorpaySubscription: async () => { h.opened.push("subscription"); },
}));

import { PRICE_CHECK_MS, PriceFreshnessWatcher } from "../PriceFreshnessWatcher";
import { StaleBuildWatcher } from "../StaleBuildWatcher";
import { BUY_CHECK_MS } from "@/lib/build/staleBuild";
import { handleProCheckout, openRazorpaySubscription } from "@/lib/billing/checkout";

let served: string | null | "silent";
let reload: ReturnType<typeof vi.fn>;
let asked: number;
const realLocation = window.location;
const at = (pathname: string) =>
  Object.defineProperty(window, "location", { configurable: true, value: { pathname, search: "", href: `https://app.test${pathname}`, reload } });
const settle = () => vi.advanceTimersByTimeAsync(0);
const say = (name: string) => document.dispatchEvent(new CustomEvent(name));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_BILLING_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_AUTORENEW_ENABLED", "true");
  served = "old";
  asked = 0;
  h.opened = [];
  h.pathname = "/pricing";
  reload = vi.fn();
  sessionStorage.clear();
  at("/pricing");
  vi.stubGlobal("fetch", async () => {
    asked += 1;
    if (served === "silent") return new Promise(() => {});
    if (served === null) throw new Error("offline");
    return new Response(JSON.stringify({ buildId: served }), { status: 200 });
  });
});
afterEach(() => {
  say("cm:checkout-closed");
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("an open /pricing page learns that its prices are old", () => {
  it("arriving from another page inside an old tab reloads at once, and that other page asked nothing", async () => {
    h.pathname = "/jobs";
    served = "new";
    const view = render(<PriceFreshnessWatcher />);
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS * 2);
    expect(asked).toBe(0);
    h.pathname = "/pricing";
    view.rerender(<PriceFreshnessWatcher />);
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("every page carries the watcher, through the root layout", () => {
    expect(readFileSync("src/app/layout.tsx", "utf8")).toContain("<PriceFreshnessWatcher />");
  });

  it("a page that stays in view reloads within a minute of the deploy, once", async () => {
    render(<PriceFreshnessWatcher />);
    await settle();
    expect(reload).not.toHaveBeenCalled();
    served = "new";
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS * 5);
    expect(reload, "the same pair of builds never reloads twice").toHaveBeenCalledTimes(1);
  });

  it("a hidden page asks nothing, and an unmounted one stops asking", async () => {
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const view = render(<PriceFreshnessWatcher />);
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS * 2);
    expect(asked).toBe(0);
    visible.mockRestore();
    view.unmount();
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS * 2);
    expect(asked).toBe(0);
  });
});

describe("no look reloads the page under something the reader would lose", () => {
  it("an open payment holds it, for the site-wide guard too, and closing the payment lets go", async () => {
    render(<><PriceFreshnessWatcher /><StaleBuildWatcher /></>);
    await settle();
    served = "new";
    say("cm:checkout-open");
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS * 2);
    expect(reload).not.toHaveBeenCalled();
    say("cm:checkout-closed");
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a payment that never said it closed holds /pricing only, not the rest of the site", async () => {
    render(<><PriceFreshnessWatcher /><StaleBuildWatcher /></>);
    await settle();
    say("cm:checkout-open");
    served = "new";
    at("/jobs");
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("typed text and the open wheel hold it; a ticked box does not", async () => {
    for (const [tag, id, type] of [["input", "promo", "text"], ["input", "agree", "checkbox"], ["div", "cmScrim", ""]]) {
      const el = document.createElement(tag);
      el.id = id;
      if (type) el.setAttribute("type", type);
      document.body.append(el);
    }
    render(<PriceFreshnessWatcher />);
    await settle();
    served = "new";
    (document.querySelector("#promo") as HTMLElement).focus();
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();
    (document.querySelector("#agree") as HTMLElement).focus();
    document.querySelector("#cmScrim")!.className = "show";
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS);
    expect(reload).not.toHaveBeenCalled();
    document.querySelector("#cmScrim")!.className = "";
    await vi.advanceTimersByTimeAsync(PRICE_CHECK_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a press on Buy looks first", () => {
  const consent = { agreed: true, version: "v", timestamp: "t" } as any;
  const DOORS: Array<[string, () => Promise<void>]> = [
    ["order", () => handleProCheckout({ planCode: "monthly" })],
    ["subscription", () => openRazorpaySubscription({ planCode: "monthly", consent })],
  ];

  it.each(DOORS)("%s: an old page is reloaded and no payment opens, though the press itself says a checkout is open", async (_name, buy) => {
    render(<PriceFreshnessWatcher />);
    await settle();
    served = "new";
    say("cm:checkout-open");
    await buy();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(h.opened).toEqual([]);
  });

  it.each(DOORS)("%s: a current page goes straight to payment, and so does one whose check fails", async (name, buy) => {
    await buy();
    served = null;
    await buy();
    expect(reload).not.toHaveBeenCalled();
    expect(h.opened).toEqual([name, name]);
  });

  it.each(DOORS)("%s: a check that never answers holds the press for a moment, never for good", async (name, buy) => {
    served = "silent";
    const press = buy();
    await vi.advanceTimersByTimeAsync(BUY_CHECK_MS - 1);
    expect(h.opened).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await press;
    expect(h.opened).toEqual([name]);
  });

  it.each(DOORS)("%s: a page that was already reloaded for this deploy is not held again", async (name, buy) => {
    served = "new";
    await buy();
    await buy();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(h.opened).toEqual([name]);
  });
});
