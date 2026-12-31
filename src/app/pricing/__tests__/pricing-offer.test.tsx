// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Owner's pricing design (5 Dec): mobile per-day framing + spin-to-unlock offer.
// The wheel is a gate, never a second price (owner, 31 Dec 2026): after a spin every card keeps the plan price, 299 /
// 499 / 1,079, and that is the amount the checkout states and the server charges.
const mockHandleProCheckout = vi.fn();
const mockOpenSubscription = vi.fn();
vi.mock("@/lib/billing/checkout", () => ({
  handleProCheckout: (...a: any[]) => mockHandleProCheckout(...a),
  openRazorpaySubscription: (...a: any[]) => mockOpenSubscription(...a),
}));
const mockAuth = vi.hoisted(() => ({ session: null as any }));
const mockFrom = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: mockAuth.session } }) },
    from: (...a: any[]) => mockFrom(...a),
  }),
}));
const mockCapture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => mockCapture(...a) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: { children: React.ReactNode }) => createElement("div", null, children) }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/seo/BreadcrumbJsonLd", () => ({ BreadcrumbJsonLd: () => null }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import PricingPage from "../page";
import PricingOffer from "@/components/billing/PricingOffer";

const reducedMotion = { matches: true, media: "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false };

describe("pricing offer + mobile per-day design", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockHandleProCheckout.mockReset();
    mockOpenSubscription.mockReset();
    mockAuth.session = { user: { id: "fixture-user" } }; // no access_token: guest offer flow
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.paddingTop = "";
    document.documentElement.style.removeProperty("--cm-bar-h");
    vi.useRealTimers();
    process.env = { ...env };
  });

  const spinToWin = async () => {
    // Auto-open after 1200ms, then spin (reduced motion: 1200ms) + 450ms finish delay.
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    const spinBtn = container.querySelector<HTMLButtonElement>("#cmSpinBtn")!;
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
    await act(async () => {
      spinBtn.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
  };

  /* 23 Dec, fresh signup on the pricing screen: the walk pressed Escape at 1280 and at 390 with the choice sheet open
     and the sheet stayed open both times, while the code declares Escape as one of its exits. Both cannot be true, so
     this cell settles it behaviourally rather than by reading the source: open the sheet, dispatch a real Escape
     keydown on the document, assert the sheet is gone. A keyboard reader has no other exit - the X was removed by the
     owner on 21 Dec and that stands - so if this cell fails, keyboard users are trapped in a sheet they cannot leave. */
  describe("Escape closes the choice sheet (23 Dec)", () => {
    const openChoice = async () => {
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      const sheet = container.querySelector("#cmChoiceSheet")!;
      expect(sheet.className).toContain("show");
      return sheet;
    };

    it("a real Escape keydown on the document closes it", async () => {
      const sheet = await openChoice();
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(sheet.className, "Escape left the sheet open").not.toContain("show");
    });

    it("closes when the key is dispatched on the sheet's own focused control and bubbles up", async () => {
      // The walk's case: the sheet is open and the reader's focus is inside it, so the key arrives at the control
      // first and has to bubble to the document handler. A stopPropagation anywhere on that path would leave the
      // sheet open with no exit for a keyboard reader.
      const sheet = await openChoice();
      const promo = container.querySelector<HTMLButtonElement>("#cmUsePromoBtn")!;
      promo.focus();
      await act(async () => {
        promo.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(sheet.className, "Escape from inside the sheet left it open").not.toContain("show");
    });

    it("and it stays closed rather than reopening on the next timer", async () => {
      const sheet = await openChoice();
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(sheet.className).not.toContain("show");
    });
  });

  // Founder's scope, 19 Dec: every eligible Pricing visit opens the drawer, repeats included. It used to open once
  // per tab through a sessionStorage flag, so a reader who closed it and came back never saw it again. The checkout
  // refusal is the part that must not regress, and the third case is the one that catches a fix that simply deletes
  // the flag along with the suppression.
  describe("the drawer opens on every eligible visit", () => {
    const openAfterArrival = async () => {
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      return container.querySelector("#cmChoiceSheet")!.className;
    };

    it("opens on a second arrival in the same tab", async () => {
      expect(await openAfterArrival()).toContain("show");
      act(() => root?.unmount());
      root = createRoot(container);
      await act(async () => {
        root!.render(createElement(PricingPage));
        await Promise.resolve();
      });
      expect(await openAfterArrival()).toContain("show");
    });

    // Founder's scope, 19 Dec: the sheet must not open on top of a tap that was already aimed at Buy in the window
    // before it rendered. That is the injury the 18 Dec walk found - a reader taps Buy, the sheet appears under the
    // finger, the tap lands on the scrim. A reader who has already interacted stands the automatic open down.
    it("does not open on top of a tap aimed at Buy in the pre-open window", async () => {
      const buy = container.querySelector<HTMLButtonElement>('button[data-plan-code]')!;
      expect(buy).toBeTruthy();
      act(() => {
        buy.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
      // The tap still lands on Buy, and with no spin and no code Buy opens the drawer itself. Nothing is bought.
      await act(async () => {
        buy.click();
        await Promise.resolve();
      });
      expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
      expect(mockHandleProCheckout).not.toHaveBeenCalled();
      expect(mockOpenSubscription).not.toHaveBeenCalled();
    });

    // The guard is a pointerdown and nothing else. A reader who scrolls inside the first second is not aiming at
    // anything, and standing the open down for them would cost them the offer on a visit they only scrolled - which is
    // the founder's original complaint, not a fix for it. This case is what keeps the guard from widening again.
    it("still opens when the reader only scrolls before the timer", async () => {
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        window.dispatchEvent(new Event("wheel"));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      expect(await openAfterArrival()).toContain("show");
    });

    // The other half, which must not change: a tap that arrives while the sheet is already up is still swallowed by
    // the scrim, and the plan behind it is not bought. jsdom does no hit-testing, so this asserts the two properties
    // that make it true - the scrim is the element a tap at those coordinates reaches, and clicking it buys nothing.
    it("keeps blocking a Buy tap while the sheet is up", async () => {
      expect(await openAfterArrival()).toContain("show");
      const scrim = container.querySelector(".cm-scrim")!;
      expect(scrim.className).toContain("show");
      const buy = container.querySelector<HTMLButtonElement>('button[data-plan-code]')!;
      expect(buy.className).not.toContain("z-[9001]");
      mockHandleProCheckout.mockClear();
      await act(async () => {
        scrim.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(mockHandleProCheckout).not.toHaveBeenCalled();
      expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    });

    it("does not open while a checkout is open", async () => {
      act(() => {
        document.dispatchEvent(new CustomEvent("cm:checkout-open"));
      });
      expect(await openAfterArrival()).not.toContain("show");
    });

    it("opens on an arrival after the checkout closes", async () => {
      act(() => {
        document.dispatchEvent(new CustomEvent("cm:checkout-open"));
        document.dispatchEvent(new CustomEvent("cm:checkout-closed"));
      });
      expect(await openAfterArrival()).toContain("show");
    });
  });

  it("records the offer shown and the spin click, so an absent wheel and an ignored wheel differ", async () => {
    // The offer had no analytics at all while every other surface on this page had some. Without these two events the
    // 5-17 Dec rage cluster could only be described, not measured.
    const events: Array<{ name: string; props: any }> = [];
    vi.mocked(mockCapture).mockImplementation((name: string, props: any) => {
      events.push({ name, props });
    });
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(events.filter((e) => e.name === "pricing_offer_shown")).toHaveLength(1);
    expect(events.find((e) => e.name === "pricing_offer_shown")!.props.surface).toBe("choice");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    const spinBtn = container.querySelector<HTMLButtonElement>("#cmSpinBtn")!;
    await act(async () => {
      spinBtn.click();
    });
    const clicks = events.filter((e) => e.name === "pricing_spin_clicked");
    expect(clicks).toHaveLength(1);
    expect(clicks[0].props.repeat).toBe(false);
    // A second click after the spin is the rage click, and it is counted as one. A click while the button is
    // disabled does not fire at all, which is why the cluster's clicks landed on the wheel behind it.
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await act(async () => {
      spinBtn.click();
    });
    const after = events.filter((e) => e.name === "pricing_spin_clicked");
    expect(after).toHaveLength(2);
    expect(after[1].props.repeat).toBe(true);
  });

  it("keeps the back link above the drawer's scrim, so the overlay cannot swallow it", async () => {
    // The scrim is fixed inset-0 at z-9000 with pointer-events auto, and it covered this link: a click at the link's own
    // coordinates hit the scrim and nothing happened, signed in and signed out, until the drawer was closed.
    //
    // jsdom does no hit-testing, so the assertion here is the property that makes the link reachable - a stacking
    // position above the scrim - and the hit-test itself was verified in a browser before this shipped:
    // elementFromPoint at the link centre returned DIV.cm-scrim.show before, A|pricing-back-to-jobs after, and
    // still returned the scrim at the Buy button, so the overlay keeps blocking what it exists to block.
    // 29 Dec 2026: the link no longer carries a z-index of its own. It was raised to z-[9001] to clear the offer
    // scrim, and that also put it above the nav drawer (z-[61] panel, z-[60] backdrop) - a page link painting over an
    // open drawer. The layering now lives in PricingOffer's style block: above the scrim by default, and keyed on
    // #cmScrim.show where :has() is supported, so it is only on top while the sheet is up. jsdom does no hit-testing,
    // so this cell pins the arrangement and not the layering; the layering was proved with elementFromPoint at 390
    // four ways (drawer open, sheet open, scrolled, scrolled with the countdown bar) on the built page.
    const link = container.querySelector('[data-testid="pricing-back-to-jobs"]')!;
    expect(link.className).toContain("relative");
    expect(link.className).not.toContain("z-[9001]");
    // textContent, not the HTML-string property: the XSS sink guard in scripts/test-xss-csp-ai-uploads.ts scans every
    // file under src/, tests included, and flags any line that names the property - the comment above this line
    // included, which is how the first version of this change reddened #4201's shard 3. Reading the style element's
    // text says the same thing.
    expect(container.textContent).toContain("[data-testid=pricing-back-to-jobs] { z-index: auto; }");
  });

  it("the spin button reads as working, not as a dead control, for the whole 5.4s", async () => {
    // Ten people across ten sessions and twenty-two rage clicks, 5-17 Dec: the only visible change on click was the
    // label, and the clicks landed on the wheel behind a disabled button. The wait has to look like a wait.
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    const spinBtn = container.querySelector<HTMLButtonElement>("#cmSpinBtn")!;
    await act(async () => {
      spinBtn.click();
    });
    // Mid-spin: busy on the class, busy to a screen reader, and the label says what is happening.
    expect(spinBtn.classList.contains("is-busy")).toBe(true);
    expect(spinBtn.getAttribute("aria-busy")).toBe("true");
    expect(spinBtn.textContent).toContain("Spinning");
    // THE ASSERTION THAT WAS MISSING. The class and the attribute are side effects of the mechanism; the ring is the
    // mechanism. The first cut wrote the label with textContent, which replaces every child and deleted the ring, and
    // the suite stayed green because it only ever checked the side effects. On the live build the button carried
    // is-busy and aria-busy and rendered no ring at all.
    const ring = spinBtn.querySelector(".cm-spin-ring");
    expect(ring, "the ring element must still be in the button while the spin runs").not.toBeNull();
    expect(getComputedStyle(ring as Element).display).not.toBe("none");
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    // After the spin the control must be usable again, not stuck mid-wait.
    expect(spinBtn.classList.contains("is-busy")).toBe(false);
    expect(spinBtn.getAttribute("aria-busy")).toBeNull();
  });

  it("entry shows a choice first: the wheel stays closed until Try your luck", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmTryLuckBtn")!.textContent).toBe("Try your luck");
    expect(container.querySelector("#cmUsePromoBtn")!.textContent).toBe("Use promo code");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
  });

  it("Use promo code closes the choice without opening the wheel and tells the page", async () => {
    const seen = vi.fn();
    document.addEventListener("cm:use-promo", seen);
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmUsePromoBtn")!.click();
    });
    document.removeEventListener("cm:use-promo", seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });



  it("does not open over an open checkout, and opens on the next visit once the checkout closes", async () => {
    // Owner, 17 Dec 2026: the drawer belongs to the pricing visit, not to the payment screen. Razorpay's checkout is
    // drawn over this page, so a drawer opening on top of it would cover the payment.
    act(() => {
      document.dispatchEvent(new CustomEvent("cm:checkout-open"));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");

    act(() => {
      document.dispatchEvent(new CustomEvent("cm:checkout-closed"));
    });
    act(() => root?.unmount());
    container.remove();
    document.body.style.overflow = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
  });

  it("auto-opens on an Apply arrival and keeps the destination the reader came to pay for", async () => {
    // Owner, 18 Dec: applying to a job opens the payment screen WITH the offer. The old behaviour held the drawer back
    // whenever the URL carried a destination (arrivedToPay, 14 Dec), which contradicted the confirmed scope. What must
    // not change is the destination itself: the reader still goes back to the job after paying.
    window.history.replaceState({}, "", "/pricing?next=%2Fjobs%3Fid%3Dfx-1");
    act(() => root?.unmount());
    container.remove();
    document.body.style.overflow = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    // The destination survived the drawer opening: opening it must not strip the reader's way back.
    expect(window.location.search).toContain("next=%2Fjobs%3Fid%3Dfx-1");

    // The page's own "No code? Try your luck" line was removed on 29 Dec (owner); the drawer is the entry.
    expect(container.querySelector('[data-testid="pricing-try-luck"]')).toBeNull();
    expect(container.querySelector("#cmTryLuckBtn")).not.toBeNull();

    window.history.replaceState({}, "", "/");
  });

  it("does not open over a payment the page is still confirming after a refresh", async () => {
    // A refresh during a payment restores it from sessionStorage and puts up the confirmation panel. That panel is a
    // payment screen too, so the drawer holds back for it exactly as it does for the checkout sheet.
    act(() => root?.unmount());
    container.remove();
    document.body.style.overflow = "";
    sessionStorage.setItem("cm_pending_payment:fixture-user", JSON.stringify({ orderId: "order_pending", paymentId: "pay_pending" }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    // The panel is up, so the guard had something to hold back: the drawer is shut for a reason, not by default.
    expect(container.textContent).toContain("Payment confirmation pending");
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
  });

  it("the offer sheets centre on the pricing column, not the viewport, and keep the slide-up", async () => {
    // jsdom has no layout, so stand in the real desktop geometry: a 1440 viewport with the
    // column laid out inside the shell's rail offset (left 244, width 1024 => centre 756).
    const column = container.querySelector("[data-cm-align='pricing-column']")!;
    const rectSpy = vi.spyOn(column, "getBoundingClientRect").mockReturnValue({
      left: 244, right: 1268, width: 1024, top: 0, bottom: 0, height: 0, x: 244, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const widthSpy = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1440);
    const shiftOf = (id: string) => container.querySelector<HTMLElement>(`#${id}`)!.style.getPropertyValue("--cm-sheet-shift");

    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    // 756 - 720 = 36px right of where a viewport-centred fixed sheet sits.
    for (const id of ["cmChoiceSheet", "cmWheelSheet", "cmResultSheet"]) expect(shiftOf(id)).toBe("36px");

    // Mobile: the column spans the viewport, so nothing moves.
    widthSpy.mockReturnValue(390);
    rectSpy.mockReturnValue({ left: 0, right: 390, width: 390, top: 0, bottom: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    for (const id of ["cmChoiceSheet", "cmWheelSheet", "cmResultSheet"]) expect(shiftOf(id)).toBe("0px");

    // The horizontal alignment rides on `translate`, so the slide-up transform is untouched.
    const css = container.querySelector("style")!.textContent!;
    expect(css).toContain("translate: var(--cm-sheet-shift, 0px) 0;");
    expect(css).toContain("transform: translateY(105%);");
    expect(css).toContain(".cm-sheet.show { transform: translateY(0); }");
  });

  // Issue #1515: the entry choice covers the Buy button and cannot be left except by
  // choosing one of its two buttons. Three exits, three tests, because they fail independently.
  const openChoice = async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
  };

  it("the entry choice carries no close control, and the scrim is still an exit", async () => {
    // Owner, 21 Dec 2026, on a screenshot of this sheet over the feed: "isko remove kardo, ye cross ko". The X is
    // gone for good, so this asserts the absence and then that the exit a thumb actually has - a tap on the scrim
    // above the sheet - still closes it and gives the page its scroll back.
    await openChoice();
    expect(container.querySelector("#cmChoiceClose")).toBeNull();
    const scrim = container.querySelector<HTMLElement>("#cmScrim")!;
    await act(async () => {
      scrim.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });

  it("the entry choice can be dismissed with Escape", async () => {
    await openChoice();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });

  it("the entry choice can be dismissed by clicking the scrim, but not by clicking inside it", async () => {
    await openChoice();
    // A click inside the sheet must not close it.
    await act(async () => {
      container.querySelector("#cmChoiceTitle")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");

    await act(async () => {
      container.querySelector<HTMLElement>("#cmScrim")!.click();
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(document.body.style.overflow).toBe("");
  });

  it("mobile tabs show per-day price and total derived from plan config", () => {
    const picker = container.querySelector('[data-testid="mobile-plan-picker"]')!;
    const text = picker.textContent!;
    // The list price, until a spin or a code.
    expect(text).toContain("₹71/day");
    expect(text).toContain("₹499/wk");
    expect(text).toContain("₹27/day");
    expect(text).toContain("₹799/mo");
    expect(text).toContain("₹20/day");
    expect(text).toContain("₹1,799/3 mo");
  });

  it("mobile card shows the billed line and big per-day price for the selected plan", async () => {
    const card = () => container.querySelector('[data-plan-card="monthly"]')!;
    expect(card().textContent).toContain("₹799");
    expect(card().textContent).toContain("/month · billed monthly");
    expect(card().textContent).toContain("₹27");
    expect(card().textContent).toContain("/day");
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="mobile-plan-picker"] input[value="weekly"]')!.click();
    });
    const weekly = container.querySelector('[data-plan-card="weekly"]')!;
    expect(weekly.textContent).toContain("/week · billed weekly");
    expect(weekly.textContent).toContain("₹71");
  });

  it("spin to win shows the timer bar, and every card strikes its list price beside the price charged", async () => {
    // Before the first tick paints, the clock must already show the real window - it used to be hardcoded to
    // "24 hr : 00 min", which flashed a 24-hour window on slow devices after the window became ten minutes.
    expect(container.querySelector("#cmMin")!.textContent).toBe("10");
    expect(container.querySelector("#cmMinUnit")!.textContent).toBe("min");
    expect(container.querySelector("#cmSecUnit")!.textContent).toBe("sec");
    await spinToWin();
    expect(container.querySelector("#cmResultSheet")!.className).toContain("show");
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    expect(container.querySelector("#cmResultSheet")!.textContent).toContain("You won a discount");
    expect(container.querySelector("#cmResultSheet")!.textContent).toContain("40% off");
    expect(container.querySelector("#cmResultSheet")!.textContent).toContain("Applied automatically to every plan");
    expect(container.querySelector("#cmBar")!.textContent).toContain("40% off expires in");
    const saved = JSON.parse(localStorage.getItem("cm_offer_v1")!);
    expect(saved.offer).toBe(40);
    expect(saved.expiresAt).toBeGreaterThan(Date.now());

    const card = container.querySelector('[data-plan-card="monthly"]')!;
    const picker = container.querySelector('[data-testid="mobile-plan-picker"]')!;
    for (const [plan, name, list, price, off] of [
      ["weekly", "Weekly", "₹499", "₹299", 40], ["monthly", "Monthly", "₹799", "₹499", 37], ["quarterly", "Quarterly", "₹1,799", "₹1,079", 40],
    ] as const) {
      const text = container.querySelector(`[data-plan-card="${plan}"]`)!.textContent!;
      expect(container.querySelector(`[data-plan-card="${plan}"] s`)!.textContent, plan).toBe(list);
      expect(text, plan).toContain(`${off}% off applied`);
      expect(container.querySelector(`[data-plan-card="${plan}"] button[data-plan-code]`)!.textContent).toBe(`Buy ${name} · ${price}`);
      const tile = picker.querySelector(`input[value="${plan}"]`)!.closest("label")!;
      expect(tile.querySelector("s")!.textContent, plan).toBe(list);
      expect(tile.textContent, plan).toContain(`−${off}%`);
      expect(tile.textContent, plan).toContain(price);
    }

    // Guests must sign in before the claim is honored: claim navigates to login, no checkout fired.
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmClaimBtn")!.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(card.textContent).toContain("₹499");
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(mockOpenSubscription).not.toHaveBeenCalled();
  });

  it("expiry ends the offer and restores the regular monthly display", async () => {
    await spinToWin();
    await act(async () => {
      // The window is ten minutes (owner, 14 Dec 2026: "wohi rakho"). Jump the clock past it and let one
      // 250ms tick notice, instead of stepping through every tick of ten minutes.
      vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 500);
      vi.advanceTimersByTime(500);
    });
    const bar = container.querySelector("#cmBar")!;
    expect(bar.className).toContain("expired");
    expect(bar.textContent).toContain("Your 40% offer has expired");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).not.toContain("40% off applied");
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly");
    expect(card.querySelector('[data-testid="pricing-desktop-price"]')!.textContent).toContain("₹799/mo");
    // Buy needs a new spin now, so the wheel has to be able to give one: the button spins again.
    expect(container.querySelector("#cmSpinBtn")!.textContent).toBe("Spin");
  });

  it("restores a saved unexpired offer from localStorage", async () => {
    // Single live page only: the offer widget uses document-level ids.
    act(() => root?.unmount());
    container.remove();
    localStorage.setItem("cm_offer_v1", JSON.stringify({ offer: 40, expiresAt: Date.now() + 5 * 60 * 1000 }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    // The wheel does not auto-open for a returning visitor.
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
  });

  it("?resetoffer clears the saved offer and the wheel reopens", async () => {
    localStorage.setItem("cm_offer_v1", JSON.stringify({ offer: 40, expiresAt: Date.now() + 5 * 60 * 1000 }));
    const { location } = window;
    // jsdom location is read-only; emulate the query by clearing via the exposed reset.
    await act(async () => {
      (window as any).CareermonkeOffer.reset();
      vi.advanceTimersByTime(400);
    });
    expect(localStorage.getItem("cm_offer_v1")).toBeNull();
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).not.toContain("40% off applied");
    void location;
  });

  /* A wheel buyer pays one amount on every renewal, so no card may name a second charge (owner, 30 Dec 2026, via main:
     "the buyer reads two prices"). The struck list price is not a charge. The cell looks for the words "then" and
     "first", with auto-renew on, so a reworded second charge is caught too. */
  it("no card names a second price for a wheel buyer, on any plan, with auto-renew on", async () => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    localStorage.clear();
    await act(async () => {
      root!.unmount();
    });
    container.innerHTML = "";
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await spinToWin();
    for (const plan of ["weekly", "monthly", "quarterly"]) {
      const card = container.querySelector(`[data-plan-card="${plan}"]`)!;
      expect(card.textContent, plan).not.toContain("then ");
      expect(card.textContent, plan).not.toContain("first ");
      // And the price it does name is the plan's.
      expect(card.textContent, plan).toMatch(/\u20B9(299|499|1,079)/);
    }
  });

  it("Get my plan scrolls the selected card into view", async () => {
    await spinToWin();
    (Element.prototype.scrollIntoView as any).mockClear();
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmBarBtn")!.click();
    });
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});

describe("signed-in offer (server API)", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const env = { ...process.env };
  const mockFetch = vi.fn();
  const activeOffer = (over: Record<string, any> = {}) => ({
    offer: {
      id: "off_1",
      status: "active",
      percent: 40,
      plan: "monthly",
      issuedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      serverNow: new Date(Date.now()).toISOString(),
      regularPaise: 49900,
      discountedPaise: 49900,
      ...over,
    },
  });

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockAuth.session = { user: { id: "fixture-user" }, access_token: "tok-1" };
    localStorage.clear();
    sessionStorage.clear();
    mockFetch.mockReset();
    // The page reads the owner's recorded order after a refresh; nothing is paid unless a test says so.
    mockFrom.mockReset();
    mockFrom.mockImplementation(() => {
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: null }) };
      return q;
    });
    vi.stubGlobal("fetch", mockFetch);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  // The two exits that are NOT the happy path. Each used to leave a control spinning with no way back.
  const spinToFinish = async () => {
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    const spinBtn = container.querySelector<HTMLButtonElement>("#cmSpinBtn")!;
    await act(async () => {
      spinBtn.click();
    });
    expect(spinBtn.classList.contains("is-busy")).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    return spinBtn;
  };

  // The page's own read on mount returns "no offer", so the wheel is offered; the spin's POST is the call that comes
  // back expired. A GET returning expired would render the spent state instead and never reach the spin.
  const expiredOnPost = () =>
    mockFetch.mockImplementation(async (_url: string, init?: any) =>
      init?.method === "POST"
        ? ({ ok: true, json: async () => ({ offer: { status: "expired" } }) } as any)
        : ({ ok: true, json: async () => ({ offer: null }) } as any)
    );

  it("clears the busy state when the offer comes back expired or used", async () => {
    expiredOnPost();
    const spinBtn = await spinToFinish();
    // A failed spin that leaves the ring turning is worse than no ring: the reader waits for a result that will not
    // come. The retry path has to put the control back.
    expect(spinBtn.classList.contains("is-busy")).toBe(false);
    expect(spinBtn.getAttribute("aria-busy")).toBeNull();
    expect(spinBtn.textContent).toContain("Spin");
  });

  it("clears the busy state when the offer request fails outright", async () => {
    mockFetch.mockImplementation(async (_url: string, init?: any) => {
      if (init?.method === "POST") throw new Error("network down");
      return { ok: true, json: async () => ({ offer: null }) } as any;
    });
    const spinBtn = await spinToFinish();
    expect(spinBtn.classList.contains("is-busy")).toBe(false);
    expect(spinBtn.getAttribute("aria-busy")).toBeNull();
    expect(spinBtn.disabled).toBe(false);
  });


  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.paddingTop = "";
    document.documentElement.style.removeProperty("--cm-bar-h");
    vi.unstubAllGlobals();
    vi.useRealTimers();
    process.env = { ...env };
  });

  const mount = async () => {
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };

  it("active server offer: bar shows with server amounts, wheel stays closed", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(mockFetch).toHaveBeenCalledWith("/api/billing/offer", expect.objectContaining({ headers: { Authorization: "Bearer tok-1" } }));
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    // A live offer leaves the sheets in the layout: only a spent offer locks them.
    for (const id of ["cmChoiceSheet", "cmWheelSheet", "cmResultSheet"]) {
      expect(container.querySelector(`#${id}`)!.hasAttribute("hidden")).toBe(false);
    }
    expect(container.querySelector("#cm-offer")!.getAttribute("data-cm-offer-locked")).toBeNull();
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.textContent).toContain("37% off applied");
    expect(card.textContent).not.toContain("then ₹");
    expect(card.querySelector("s")!.textContent).toBe("₹799");
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly · ₹499");
  });

  it("a wheel buyer's authorisation sentence names the plan price and its monthly period", async () => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    const label = card.querySelector('[data-testid="autorenew-consent-sentence"]')!;
    expect(label.textContent).toContain("₹499 every month");
    expect(label.textContent).not.toContain("every 30 days");
  });

  it("used offer: no wheel, and the cards show the price this account pays, with no gate on Buy", async () => {
    // Paid with the offer, and she ruled the drawer out for this reader: "must not be shown the drawer, the wheel or
    // the promo option for it". They can buy again with no spin (owner, 31 Dec 2026).
    mockHandleProCheckout.mockClear();
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer({ status: "used" }) });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmTryLuckBtn")).toBeNull();
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.querySelector("s")!.textContent).toBe("₹799");
    const buy = card.querySelector<HTMLButtonElement>("button[data-plan-code]")!;
    expect(buy.textContent).toBe("Buy Monthly · ₹499");
    await act(async () => { buy.click(); await Promise.resolve(); });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
    mockHandleProCheckout.mockClear();
  });

  it("no spin and no code: Buy opens the drawer with both choices, and nothing is sent", async () => {
    mockHandleProCheckout.mockClear();
    mockOpenSubscription.mockClear();
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ offer: null, currentPlan: null, paidBefore: false }) });
    await mount();
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    // Buy charges nothing yet, so the card asks for no authorisation yet.
    expect(card.querySelector('[data-testid="autorenew-consent-sentence"]')).toBeNull();
    await act(async () => { card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click(); await Promise.resolve(); });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    expect(container.querySelector("#cmTryLuckBtn")).not.toBeNull();
    expect(container.querySelector("#cmUsePromoBtn")).not.toBeNull();
    expect(container.querySelector("#promo-code")!.getAttribute("placeholder")).toBe("BANANA40");
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(mockOpenSubscription).not.toHaveBeenCalled();
  });

  it("an account that has paid before sees the struck price at once, no drawer, and Buy goes on", async () => {
    mockOpenSubscription.mockClear();
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ offer: null, currentPlan: null, paidBefore: true }) });
    await mount();
    await act(async () => { vi.advanceTimersByTime(3000); await Promise.resolve(); });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    const card = container.querySelector('[data-plan-card="weekly"]')!;
    expect(card.querySelector("s")!.textContent).toBe("₹499");
    await act(async () => { card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click(); await Promise.resolve(); });
    expect(mockOpenSubscription).toHaveBeenCalledTimes(1);
    expect(mockOpenSubscription.mock.calls[0][0]).toMatchObject({ planCode: "weekly", offerId: undefined, consent: { recurring_paise: 29900 } });
    mockOpenSubscription.mockClear();
  });

  it.each(["SUBSCRIPTION_OFFER_REQUIRED", "SUBSCRIPTION_OFFER_EXPIRED"])("the server answers %s: the list price is back and the drawer opens", async (code) => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockImplementation(async (url: string) => ({ ok: true, json: async () => (String(url).includes("/offer") ? activeOffer() : { currentPlan: null, paidBefore: false }) }));
    mockOpenSubscription.mockImplementation(async (opts: any) => { opts.onFailure(code); opts.onError("fixture"); });
    await mount();
    await act(async () => { vi.advanceTimersByTime(100); await Promise.resolve(); });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    const buy = card.querySelector<HTMLButtonElement>("button[data-plan-code]")!;
    expect(buy.textContent).toBe("Buy Monthly · ₹499");
    await act(async () => { buy.click(); for (let i = 0; i < 4; i++) await Promise.resolve(); });
    expect(buy.textContent).toBe("Buy Monthly");
    expect(buy.disabled).toBe(false);
    expect(card.querySelector("s")).toBeNull();
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    mockOpenSubscription.mockReset();
  });

  it("the server answers that the offer is spent: this account has paid, so the price stays and no drawer opens", async () => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockImplementation(async (url: string) => ({ ok: true, json: async () => (String(url).includes("/offer") ? activeOffer() : { currentPlan: null, paidBefore: false }) }));
    mockOpenSubscription.mockImplementation(async (opts: any) => { opts.onFailure("SUBSCRIPTION_OFFER_USED"); opts.onError("fixture"); });
    await mount();
    await act(async () => { vi.advanceTimersByTime(100); await Promise.resolve(); });
    const buy = container.querySelector<HTMLButtonElement>('[data-plan-card="monthly"] button[data-plan-code]')!;
    await act(async () => { buy.click(); for (let i = 0; i < 4; i++) await Promise.resolve(); });
    expect(buy.textContent).toBe("Buy Monthly · ₹499");
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    await act(async () => { buy.click(); for (let i = 0; i < 4; i++) await Promise.resolve(); });
    expect(mockOpenSubscription).toHaveBeenCalledTimes(2);
    expect(mockOpenSubscription.mock.calls[1][0].offerId).toBeUndefined();
    mockOpenSubscription.mockReset();
  });

  it("clicking the real Buy button is what tells the drawer a checkout is open", async () => {
    // The guard in the drawer is only worth anything if the page still announces its checkout. This drives the real
    // button, so deleting either dispatch line in the page fails here rather than passing 26 green tests.
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    await mount();
    await act(async () => { vi.advanceTimersByTime(100); });
    const buy = container.querySelector<HTMLButtonElement>('[data-plan-code="monthly"]')!;
    expect(buy.disabled).toBe(false);
    act(() => {
      buy.click();
    });
    // No assertion on the click itself: a click that does nothing announces nothing, so the drawer opens and the
    // assertion at the end of this test is what fails. That is the check this test exists for.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    // This test drove a real checkout; leave the spy as the next test expects to find it.
    mockHandleProCheckout.mockClear();
  });

  it("a checkout that fails hands the visit back, so the drawer can still open", async () => {
    // The close announcement is what clears the guard. If it is dropped the flag sticks true and the drawer never
    // opens again for the rest of the visit - a quiet failure nobody would report as a bug.
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    mockHandleProCheckout.mockImplementation(async (opts: any) => {
      opts.onError("CHECKOUT_FAILED");
    });
    await mount();
    await act(async () => { vi.advanceTimersByTime(100); });
    const buy = container.querySelector<HTMLButtonElement>('[data-plan-code="monthly"]')!;
    expect(buy.disabled).toBe(false);
    act(() => {
      buy.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    mockHandleProCheckout.mockReset();
  });

  it("a pending payment found when Buy is pressed keeps the drawer shut for the rest of the visit", async () => {
    // The restore effect catches a pending payment that was there when the page loaded. This is the one that shows
    // up after it, so the handler announces it too instead of relying on the restore having run.
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    await mount();
    await act(async () => { vi.advanceTimersByTime(100); });
    sessionStorage.setItem("cm_pending_payment:fixture-user", JSON.stringify({ orderId: "order_pending", paymentId: "pay_pending" }));
    const buy = container.querySelector<HTMLButtonElement>('[data-plan-code="monthly"]')!;
    expect(buy.disabled).toBe(false);
    act(() => {
      buy.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLButtonElement>('[data-plan-code="monthly"]')!.disabled).toBe(true);
  });

  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(1500);
      });
    }
  };

  it("a pending payment for another account hands the visit back to the drawer", async () => {
    // The recovery effect closes the guard when the pending payment belongs to an account this page is no longer
    // showing. Drop that close and the flag sticks true: the drawer never opens again for the rest of the visit.
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ offer: null }) });
    sessionStorage.setItem("cm_pending_payment:fixture-user", JSON.stringify({ orderId: "order_pending", paymentId: "pay_pending" }));
    await mount();
    expect(container.textContent).toContain("Payment confirmation pending");
    mockAuth.session = { user: { id: "second-user" }, access_token: "tok-2" };
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_auth_updated"));
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(container.textContent).not.toContain("Payment confirmation pending");
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
  });

  it("a payment confirmed after a refresh hands the visit back to the drawer", async () => {
    // Same shape: the retry that finds the order paid closes the guard. Without that close the drawer stays shut for
    // the whole visit even though nothing is pending any more.
    const previousKey = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_fixture";
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ offer: null }) });
    sessionStorage.setItem("cm_pending_payment:fixture-user", JSON.stringify({ orderId: "order_pending", paymentId: "pay_pending" }));
    mockFrom.mockImplementation(() => {
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { status: "paid" }, error: null }) };
      return q;
    });
    await mount();
    const check = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Check payment status") as HTMLButtonElement;
    expect(check).toBeTruthy();
    await act(async () => {
      check.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle();
    expect(container.textContent).not.toContain("Payment confirmation pending");
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = previousKey;
  });

  // Main, 19 Dec 2026: the server reissues a lapsed row for a reader with no paid order, but the page treated
  // "expired" as "you have had your spin" and withdrew the wheel from BOTH entries - the sheet's button and the page's
  // own link. With nothing to click, nothing ever called the issue route, so the reissue was unreachable and the
  // migration changed nothing a reader could see.
  //
  // "expired" can only mean an unpaid lapse: offerStatus answers "used" whenever the reader has a paid order. So this
  // state keeps the wheel on both entries, and the spin is what rewrites the row.
  it("expired offer with no paid order: the wheel is offered again in the drawer", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer({ status: "expired" }) });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    // Entry 1: the drawer's own button renders again, because offerLocked is not set for this state.
    expect(container.querySelector("#cmTryLuckBtn")).not.toBeNull();
    // The page's own link was the second entry until 29 Dec, when the owner removed that line.
    expect(container.querySelector('[data-testid="pricing-try-luck"]')).toBeNull();
    // And no expired banner: the offer is not gone, so the page must not say it is.
    expect((container.querySelector("#cmBarNote")!.textContent || "")).not.toContain("has expired");
  });

  it("the spin on a lapsed row is what rewrites it, and it hands back a live offer", async () => {
    // The initial read answers expired; the issue call the spin makes answers active, which is what the reissue does.
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => activeOffer({ status: "expired" }) })
      .mockResolvedValue({ ok: true, json: async () => activeOffer({ status: "active" }) });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockFetch).toHaveBeenCalledWith("/api/billing/offer", expect.objectContaining({ method: "POST" }));
    // The issue call answered active, so the offer is live: its bar is up, which is the whole point of the reissue being
    // reachable from the page.
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    expect(container.querySelector("#cmBar")!.className).not.toContain("note");
  });

  it("a failed offer read is stated, never papered over with the local guest offer", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: "OFFER_UNAVAILABLE" }) });
    await mount();
    await act(async () => {
      // Async advance: the read retries at 300ms then 900ms and each attempt resumes on a microtask, so a synchronous
      // advance runs the timers without letting the awaits between them settle - the note was still empty when the
      // cell looked. The claim below is unchanged.
      await vi.advanceTimersByTimeAsync(2000);
    });
    // The guest flow would have opened the wheel and shown 40% off that the charge never honours.
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBarNote")!.textContent).toContain("could not load your discount");
    expect(localStorage.getItem("cm_offer_v1")).toBeNull();
    expect(container.querySelector('[data-plan-card="monthly"]')!.textContent).not.toContain("40% off applied");
    // And no money claim anywhere: live on 81668d3a this state said "Regular prices apply" and then rendered "40% off
    // expires in 10 min : 00 sec" beside a Get my plan button, with no offer row behind it. The countdown and the
    // button are not in the document at all, so there is nothing for a later timer to light up.
    expect(container.querySelector(".cm-bar-live")).toBeNull();
    expect(container.querySelector("#cmMin")).toBeNull();
    expect(container.querySelector("#cmBarBtn")).toBeNull();
    // And the timer cannot come back: the bar stays a sentence even after the clock would have ticked.
    await act(async () => {
      vi.advanceTimersByTime(30000);
    });
    expect(container.querySelector("#cmMin")).toBeNull();
    expect(container.querySelector("#cmBarBtn")).toBeNull();
  });

  it("no offer yet: wheel opens, spin POSTs once and shows server amounts, claim closes sheets", async () => {
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, json: async () => activeOffer() };
      return { ok: true, json: async () => ({ offer: null }) };
    });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    expect(container.querySelector("#cmWheelSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(600);
    });
    expect(mockFetch).toHaveBeenCalledWith("/api/billing/offer", expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer tok-1" } }));
    const sheet = container.querySelector("#cmResultSheet")!;
    expect(sheet.className).toContain("show");
    expect(sheet.textContent).toContain("40% off");
    expect(sheet.textContent).toContain("Applied automatically to every plan");
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmClaimBtn")!.click();
      vi.advanceTimersByTime(300);
    });
    expect(sheet.className).not.toContain("show");
    expect(mockHandleProCheckout).not.toHaveBeenCalled();
  });

  it("POST failure degrades gracefully: no discount, spin re-enabled", async () => {
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: false, status: 503, json: async () => ({ error: "OFFER_UNAVAILABLE", code: "OFFER_UNAVAILABLE" }) };
      return { ok: true, json: async () => ({ offer: null }) };
    });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    // Entry choice shows first; "Try your luck" opens the wheel as before.
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(300);
    });
    expect(container.querySelector("#cmResultSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
    expect(container.querySelector('[data-plan-card="monthly"]')!.textContent).not.toContain("40% off applied");
    expect(container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.textContent).toBe("Spin");
  });

  it("a spin answered with an expired row states the end instead of a fake win", async () => {
    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, json: async () => activeOffer({ status: "expired" }) };
      return { ok: true, json: async () => ({ offer: null }) };
    });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1300);
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(container.querySelector("#cmResultSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBarNote")!.textContent).toContain("has expired");
    expect(container.querySelector('[data-plan-card="monthly"]')!.textContent).not.toContain("40% off applied");
  });

  // The consumed state is the one that has no wheel: a paid reader gets nothing to spin. (An expired-but-unpaid row is
  // the opposite case now - the server reissues it, so the wheel stays reachable.)
  it("an account with no live offer has no wheel in the layout, and cannot spin one up", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer({ status: "used" }) });
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    // The bar said "expired" while the wheel stayed laid out underneath it. Both read the same state now:
    // the wheel and the result are out of the layout, and the drawer is what the reader is shown.
    for (const id of ["cmWheelSheet", "cmResultSheet"]) {
      expect(container.querySelector(`#${id}`)!.hasAttribute("hidden")).toBe(true);
    }
    expect(container.querySelector("#cmChoiceSheet")!.hasAttribute("hidden")).toBe(false);
    expect(container.querySelector("#cmTryLuckBtn")).toBeNull();
    expect(container.querySelector("#cm-offer")!.getAttribute("data-cm-offer-locked")).toBe("true");
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");

    // A page open from before the state was known must not be able to claim either.
    (window as any).CareermonkeOffer.open();
    await act(async () => {
      container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click();
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
    });
    expect(container.querySelector("#cmWheelSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmResultSheet")!.className).not.toContain("show");
    expect(mockFetch.mock.calls.filter((c: any[]) => c[1]?.method === "POST")).toHaveLength(0);
  });

  /* Owner, 30 Dec 2026: "no one-time, from the start it is a subscription". An active offer
     takes the SUBSCRIPTION path, the authorisation sentence is shown, and the request carries both the offer id and the amount the
     page shows, which is the plan price. */
  it.each([
    ["weekly", 29900],
    ["monthly", 49900],
    ["quarterly", 107900],
  ])(
    "buy %s with an active offer is a subscription carrying the offer and the amount the page shows",
    async (plan, recurringPaise) => {
      mockHandleProCheckout.mockClear();
      mockOpenSubscription.mockClear();
      process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
      mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
      await mount();
      await act(async () => {
        vi.advanceTimersByTime(2000);
        await Promise.resolve();
      });
      const card = container.querySelector(`[data-plan-card="${plan}"]`)!;
      expect(card.textContent).toContain(plan === "monthly" ? "37% off applied" : "40% off applied");
      // The price on the card is the plan's, in whole rupees.
      expect(card.textContent).toContain(new Intl.NumberFormat("en-IN").format(recurringPaise / 100));
      expect(card.querySelector('[data-testid="autorenew-consent-sentence"]')).not.toBeNull();
      await act(async () => {
        card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockHandleProCheckout).not.toHaveBeenCalled();
      expect(mockOpenSubscription).toHaveBeenCalledTimes(1);
      expect(mockOpenSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          planCode: plan,
          offerId: "off_1",
          consent: expect.objectContaining({ recurring_paise: recurringPaise }),
        })
      );
    }
  );

  /* A code opens the checkout at the plan price and never below it (owner, 31 Dec 2026: 299 / 499 / 1,079 is the floor),
     whatever its own percent says, so the card shows the same marker and price as after a spin. */
  it("a 20% promo code shows the same marker and price as a spin", async () => {
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockImplementation(async (url: string) =>
      String(url).includes("/api/billing/promo/check")
        ? { ok: true, json: async () => ({ percent: 20, discountedPaise: 49900, regularPaise: 49900 }) }
        : { ok: true, json: async () => ({ offer: null }) }
    );
    await mount();
    const input = container.querySelector<HTMLInputElement>("#promo-code")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "SAVE20");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly · ₹499");
    expect(card.querySelector("s")!.textContent).toBe("₹799");
    expect(card.textContent).toContain("37% off applied");
    expect(card.textContent).not.toContain("20%");
  });

  /* The third buyer (30 Dec 2026): a typed promo code is a one-time order too, so it keeps the one-time path and the
     authorisation sentence stays off. Without this cell the promo path is only protected by the offer cell, one term away. */
  it("buy with a promo code uses the one-time path with promoCode, and shows no authorisation sentence", async () => {
    mockHandleProCheckout.mockClear();
    mockOpenSubscription.mockClear();
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    mockFetch.mockImplementation(async (url: any) =>
      String(url).includes("/promo/check")
        ? { ok: true, status: 200, json: async () => ({ percent: 40, discountedPaise: 49900, regularPaise: 49900 }) }
        : { ok: false, status: 503, json: async () => ({ error: "fixture stops here" }) }
    );
    await mount();
    const input = container.querySelector<HTMLInputElement>("#promo-code")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "FIXTURE40");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(card.querySelector('[data-testid="autorenew-consent-sentence"]')).toBeNull();
    await act(async () => {
      card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockOpenSubscription).not.toHaveBeenCalled();
    expect(mockHandleProCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ planCode: "monthly", promoCode: "FIXTURE40" })
    );
  });

  it.each(["weekly", "monthly", "quarterly"])(
    "buy %s with a promo code is a one-time order carrying promoCode, with no authorisation sentence, when auto-renew is on",
    async (plan) => {
      mockHandleProCheckout.mockClear();
      mockOpenSubscription.mockClear();
      process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
      mockFetch.mockImplementation(async (url: string) =>
        String(url).includes("/api/billing/promo/check")
          ? { ok: true, json: async () => ({ percent: 20, discountedPaise: 49900, regularPaise: 49900 }) }
          : { ok: true, json: async () => ({ offer: null }) }
      );
      await mount();
      const input = container.querySelector<HTMLInputElement>("#promo-code")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "SAVE20");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      const card = container.querySelector(`[data-plan-card="${plan}"]`)!;
      expect(card.textContent).toContain(plan === "monthly" ? "37% off applied" : "40% off applied");
      expect(card.querySelector('[data-testid="autorenew-consent-sentence"]')).toBeNull();
      await act(async () => {
        card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      });
      expect(mockOpenSubscription).not.toHaveBeenCalled();
      expect(mockHandleProCheckout).toHaveBeenCalledTimes(1);
      expect(mockHandleProCheckout).toHaveBeenCalledWith(
        expect.objectContaining({ planCode: plan, promoCode: "SAVE20", offerId: undefined })
      );
    }
  );

  it("a 409 offer rejection at order creation clears the offer state and hides the bar", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => activeOffer() });
    mockHandleProCheckout.mockImplementation((opts: any) => opts.onOfferRejected?.("OFFER_EXPIRED"));
    await mount();
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    const card = container.querySelector('[data-plan-card="monthly"]')!;
    expect(container.querySelector("#cmBar")!.className).toContain("show");
    await act(async () => {
      card.querySelector<HTMLButtonElement>("button[data-plan-code]")!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(card.querySelector("button[data-plan-code]")!.textContent).toBe("Buy Monthly");
    expect(card.querySelector("s")).toBeNull();
    expect(container.querySelector("#cmBar")!.className).not.toContain("show");
  });

  it("an offer that lapses on the page can be spun again, and the second spin opens Buy again", async () => {
    let live = true;
    mockFetch.mockImplementation(async (url: string, init?: any) => ({
      ok: true,
      json: async () => {
        if (!String(url).includes("/offer")) return { currentPlan: null, paidBefore: false };
        if (init?.method === "POST") live = true;
        return live ? activeOffer({ expiresAt: new Date(Date.now() + 60_000).toISOString() }) : { offer: null };
      },
    }));
    await mount();
    await act(async () => { vi.advanceTimersByTime(100); });
    const buy = container.querySelector<HTMLButtonElement>('[data-plan-card="monthly"] button[data-plan-code]')!;
    expect(buy.textContent).toBe("Buy Monthly · ₹499");
    live = false;
    await act(async () => { vi.setSystemTime(Date.now() + 61_000); vi.advanceTimersByTime(500); });
    expect(buy.textContent).toBe("Buy Monthly");
    await act(async () => { buy.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>("#cmTryLuckBtn")!.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>("#cmSpinBtn")!.click(); });
    for (let i = 0; i < 3; i++) await act(async () => { vi.advanceTimersByTime(700); for (let j = 0; j < 6; j++) await Promise.resolve(); });
    expect(mockFetch.mock.calls.filter((c: any[]) => c[1]?.method === "POST")).toHaveLength(1);
    expect(buy.textContent).toBe("Buy Monthly · ₹499");
  });

  it("GET failure (503) is stated, and a signed-in page never falls back to the local guest offer", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: "x", code: "OFFER_UNAVAILABLE" }) });
    await mount();
    await act(async () => {
      // Async advance: the read retries at 300ms then 900ms and each attempt resumes on a microtask, so a synchronous
      // advance runs the timers without letting the awaits settle. The claim below is unchanged.
      await vi.advanceTimersByTimeAsync(1300);
    });
    // Before this, the page silently ran the guest flow: 40% off on screen, list price on the Razorpay sheet.
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
    expect(container.querySelector("#cmBarNote")!.textContent).toContain("could not load your discount");
    expect(localStorage.getItem("cm_offer_v1")).toBeNull();
  });
});

describe("the offer sheets when they are closed", () => {
  // Live walk, 18 Dec: three aria-modal dialogs sat off-screen with their buttons still focusable, and a
  // full-viewport scrim existed on every load behind the auto-opened sheet.
  let root: Root | null = null;
  let container: HTMLElement;

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    mockAuth.session = { user: { id: "fixture-user" } };
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    vi.stubGlobal("matchMedia", vi.fn(() => reducedMotion));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingPage));
      await Promise.resolve();
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container.remove();
    document.body.style.overflow = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const sheet = (id: string) => container.querySelector(`#${id}`)!;

  it("a closed sheet is out of the tab order and out of the accessibility tree", async () => {
    const wheel = sheet("cmWheelSheet");
    expect(wheel.className).not.toContain("show");
    expect(wheel.hasAttribute("inert")).toBe(true);
    expect(wheel.getAttribute("aria-hidden")).toBe("true");
    expect(wheel.hasAttribute("aria-modal")).toBe(false);
    // Its controls are still in the DOM, which is why inert is what keeps them out of the tab order.
    expect(wheel.querySelectorAll("button").length).toBeGreaterThan(0);
  });

  it("an open sheet is modal, and stops being so when it closes", async () => {
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    const choice = sheet("cmChoiceSheet");
    expect(choice.className).toContain("show");
    expect(choice.getAttribute("aria-modal")).toBe("true");
    expect(choice.hasAttribute("inert")).toBe(false);
    expect(choice.hasAttribute("aria-hidden")).toBe(false);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(choice.className).not.toContain("show");
    expect(choice.hasAttribute("inert")).toBe(true);
    expect(choice.hasAttribute("aria-modal")).toBe(false);
  });

  it("the scrim follows the sheets instead of outliving them", async () => {
    const scrim = sheet("cmScrim");
    expect(scrim.className).not.toContain("show");
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(scrim.className).toContain("show");
    act(() => {
      scrim.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    // A scrim with nothing on it is a full-viewport blocker: this is the shape that swallowed Buy Monthly.
    expect(scrim.className).not.toContain("show");
    expect(getComputedStyle(scrim).pointerEvents).not.toBe("auto");
  });
});

/* Money-adjacent, 20 Dec. A reader who already holds a plan must not be offered a discount on it: the sheet exists to
   sell a first plan, and showing it to a subscriber reads as a site that does not know who is looking at it. The
   refusal is `ownsPlanRef` inside openChoice; mutation showed 47/47 cells still passed with it removed. */
describe("the drawer stays shut for a reader who already holds a plan", () => {
  let root: Root | null = null;
  let container: HTMLElement;

  const mount = async (ownsPlan: boolean) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(PricingOffer, { authReady: true, accessToken: null, ownsPlan }));
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
  };

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
    window.matchMedia = vi.fn().mockImplementation(() => reducedMotion) as any;
    (Element.prototype as any).scrollIntoView = vi.fn();
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.useRealTimers();
  });

  it("opens for a reader with no plan, so the next cell is not passing for want of a sheet", async () => {
    await mount(false);
    expect(container.querySelector("#cmChoiceSheet")!.className).toContain("show");
  });

  it("does not open for a reader who already holds a plan", async () => {
    await mount(true);
    expect(container.querySelector("#cmChoiceSheet")!.className).not.toContain("show");
  });
});
