// @vitest-environment jsdom
// Live on 31 Dec 2026, as a guest at 1280 and 390: the discount sheet opens by itself, its scrim covers the page, and the
// first click on Buy went to the scrim. The sheet closed and nothing said why.
//
// jsdom has no layout, so `under` below stands in for the hit test: of the page's own scrims and the Buy button, it gives
// what can take a click at that point, top one first, by the computed styles of the page's own style block. The same
// click was made in Chromium at both widths (card body). The message is the real one, from the real toast container.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, Fragment } from "react";
import { act, cleanup, render } from "@testing-library/react";

const checkout = vi.hoisted(() => ({ start: vi.fn(async () => {}) }));
vi.mock("@/lib/billing/checkout", () => ({ handleProCheckout: checkout.start, openRazorpaySubscription: checkout.start }));
const auth = vi.hoisted(() => ({ session: null as any }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => ({ data: { session: auth.session } }) }, from: vi.fn() }) }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));

import { ToastContainer, toast } from "react-toastify";
import PricingPage from "../page";

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const isUp = (id: string) => el(id).classList.contains("show");
const buyButton = () => el<HTMLButtonElement>('[data-plan-card="monthly"] button[data-plan-code]');
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** What can take a click at the centre of Buy, top one first. */
const under = () =>
  [el("#cmScrim2"), el("#cmScrim"), buyButton()].filter((e) => getComputedStyle(e).pointerEvents !== "none");
/** One press at the centre of Buy, as a browser delivers it: only the top element gets it. */
const pressBuy = () =>
  act(async () => {
    under()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 200, clientY: 400 }));
    await vi.advanceTimersByTimeAsync(50);
  });

let reached: string[];
let watching: { seen?: (entries: { target: Element; isIntersecting: boolean }[]) => void };

const open = async (width: number) => {
  window.innerWidth = width;
  render(createElement(Fragment, null, createElement(PricingPage), createElement(ToastContainer)));
  buyButton().addEventListener("click", () => reached.push("buy"));
  await pass(50); // The session answer; the sheet opens 1.2 s after it.
  await pass(1300);
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_BILLING_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_AUTORENEW_ENABLED", "true");
  vi.useFakeTimers();
  auth.session = null;
  reached = [];
  watching = {};
  checkout.start.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} }) as any;
  (Element.prototype as any).scrollIntoView = vi.fn();
  (document as any).elementsFromPoint = () => under();
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  delete (document as any).elementsFromPoint;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe.each([1280, 390])("a guest at %i wide, with the discount sheet open on load", (width) => {
  it("one press on Buy reaches Buy, and the page says what is missing", async () => {
    await open(width);
    expect(isUp("#cmChoiceSheet")).toBe(true);
    expect(under()[0].id, "the scrim is on top of Buy").toBe("cmScrim");

    await pressBuy();

    expect(reached).toEqual(["buy"]);
    expect(document.body.textContent).toContain("Spin the wheel or use a promo code first. Then press Buy again.");
    expect(isUp("#cmChoiceSheet"), "the sheet with both choices stays").toBe(true);
    expect(checkout.start).not.toHaveBeenCalled();
  });

  it("the scrim takes no click while its sheet is not on the screen, and does once it is", async () => {
    vi.stubGlobal("IntersectionObserver", class {
      constructor(seen: any) { watching.seen = seen; }
      observe() {}
      disconnect() {}
    });
    await open(width);
    expect(isUp("#cmChoiceSheet")).toBe(true);
    expect(under()[0]).toBe(buyButton());

    act(() => watching.seen?.([{ target: el("#cmChoiceSheet"), isIntersecting: true }]));
    expect(under()[0].id).toBe("cmScrim");
  });
});

it("a press on Buy while the wheel is up keeps the wheel, and says what is missing", async () => {
  await open(390);
  act(() => el("#cmTryLuckBtn").click());
  await pressBuy();
  expect(reached).toEqual(["buy"]);
  expect(document.body.textContent).toContain("Spin the wheel or use a promo code first.");
  expect([isUp("#cmWheelSheet"), isUp("#cmChoiceSheet")]).toEqual([true, false]);
});

it("a reader who holds a live offer pays with one press: the sheets close and the checkout starts once", async () => {
  auth.session = { access_token: "t", user: { id: "u1", email: "t@example.test" } };
  const now = new Date();
  const offer = { id: "o1", status: "active", discountedPaise: 49900, regularPaise: 79900, serverNow: now.toISOString(), expiresAt: new Date(+now + 600000).toISOString() };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ offer, currentPlan: null, paidBefore: false }) })));
  await open(390);
  expect(isUp("#cmChoiceSheet")).toBe(true);
  await pressBuy();
  expect(checkout.start).toHaveBeenCalledTimes(1);
  expect(["#cmChoiceSheet", "#cmWheelSheet", "#cmResultSheet", "#cmScrim"].filter(isUp)).toEqual([]);
  expect(document.body.style.overflow).toBe("");
});

it("a press on the scrim away from Buy still closes the sheet, with no message", async () => {
  await open(390);
  (document as any).elementsFromPoint = () => [el("#cmScrim"), document.body];
  act(() => el("#cmScrim").click());
  expect(isUp("#cmChoiceSheet")).toBe(false);
  expect(document.body.textContent).not.toContain("Spin the wheel or use a promo code first.");
});
