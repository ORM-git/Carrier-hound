"use client";

/**
 * Pricing offer (owner's design, 5 Dec, superseding the 4 Dec preview): the ten-minute
 * "% off expires" bar, the "Spin to unlock your personal plan!" sheet and the "You won a
 * discount" sheet, ported from the owner's HTML. His markup, styles and behavior are kept
 * as-is: brand lime/deep-navy wheel with dark labels on lime slices, segments [10,30,15,25,20,40],
 * no dismiss before the spin, "40% off" win text, "Applied automatically to every plan".
 *
 * Money boundary: the discount is UI/state only. CONFIG.checkoutUrl stays null and
 * nothing here touches plan prices, Razorpay amounts or the payment server. The monthly
 * reference price comes from PLAN_PRICING (the single source of truth), never hardcoded.
 *
 * The page listens for the same CustomEvents as the preview: cm:offer-claimed,
 * cm:offer-expired, cm:get-plan, cm:offer-reset.
 */
import React, { useEffect, useRef, useState } from "react";
import { PLAN_PRICING } from "@/config/plans";
import { offerCountdown } from "@/lib/billing/offerCountdown";
import { toast } from "react-toastify";
import { phCapture } from "@/lib/analytics/posthog";

const OFFER_CSS = `
  :root {
    --cm-blue:          #2540E8;
    --cm-lime:          #D4F73A;
    --cm-ink:           #0E1330;
    --cm-muted:         #6B7290;

    --cm-wheel-sheet:   #2540E8;
    --cm-wheel-text:    #FFFFFF;
    --cm-wheel-soft:    rgba(255,255,255,0.75);
    --cm-cta:           #D4F73A;
    --cm-cta-text:      #0B0B0B;

    --cm-seg-light:     #D4F73A;   /* brand lime */
    --cm-seg-dark:      #101C7A;   /* deep navy */
    --cm-seg-line:      #FFFFFF;
    --cm-seg-label:     #FFFFFF;   /* on navy */
    --cm-seg-label-alt: #0B0B0B;   /* on lime */
    --cm-rim:           #1A2CB5;
    --cm-rim-inner:     #EEF1FF;
    --cm-bulb:          #FFD84D;
    --cm-bulb-dim:      #FFF3C4;
    --cm-hub:           #FFFFFF;
    --cm-hub-dot:       #101C7A;
    --cm-pointer:       #D4F73A;

    --cm-scrim:         rgba(8, 14, 60, 0.5);
    --cm-sheet:         #FFFFFF;
    --cm-sheet-title:   #2540E8;
    --cm-win-bg:        #F5F7FF;
    --cm-win-line:      #D9DFFF;
    --cm-win-amount:    #2540E8;

    --cm-confetti-1:    #D4F73A;
    --cm-confetti-2:    #2540E8;
    --cm-confetti-3:    #7C8CFF;
    --cm-confetti-4:    #FF7AB8;
    --cm-confetti-5:    #FFD24A;

    --cm-urgent:        #D92D20;   /* timer red */
    --cm-bar-bg:        #FFFFFF;
    --cm-bar-line:      #E5E8F2;
    --cm-bar-btn:       #2540E8;
    --cm-bar-btn-text:  #FFFFFF;

    --cm-font: Plus Jakarta Sans, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  }

  :where(#cm-offer, #cm-offer *) { box-sizing: border-box; margin: 0; padding: 0; }
  #cm-offer { font-family: var(--cm-font); -webkit-font-smoothing: antialiased; }

  .cm-scrim {
    position: fixed; inset: 0;
    background: var(--cm-scrim);
    opacity: 0; pointer-events: none;
    transition: opacity .3s ease;
    z-index: 9000;
  }
  .cm-scrim.show { opacity: 1; pointer-events: auto; }
  .cm-scrim.light { background: rgba(8, 14, 60, 0.25); z-index: 9002; }

  .cm-sheet {
    position: fixed; left: 0; right: 0; bottom: 0;
    margin: 0 auto;
    width: 100%; max-width: 480px; max-height: 92dvh;
    overflow-y: auto;
    border-radius: 28px 28px 0 0;
    text-align: center;
    /* The sheet is fixed to the viewport, but the page content sits inside the app
       shell, which offsets it by the icon rail. --cm-sheet-shift carries the measured
       difference between the viewport centre and the pricing column centre, so the
       drawer lines up with the column. It stays 0px until measured (mobile: 0).
       It rides on the translate property, not transform, so the slide-up below is untouched. */
    translate: var(--cm-sheet-shift, 0px) 0;
    transform: translateY(105%);
    transition: transform .5s cubic-bezier(.22, 1, .36, 1);
    box-shadow: 0 -10px 40px rgba(0,0,0,0.2);
  }
  .cm-sheet.show { transform: translateY(0); }
  .cm-handle { width: 40px; height: 5px; border-radius: 99px; margin: 0 auto; }

  #cmWheelSheet {
    background: var(--cm-wheel-sheet);
    color: var(--cm-wheel-text);
    padding: 10px 22px max(22px, env(safe-area-inset-bottom));
    z-index: 9001;
  }
  #cmWheelSheet .cm-handle { background: rgba(255,255,255,0.35); }
  .cm-title {
    margin-top: 18px;
    font-size: clamp(24px, 7vw, 28px);
    line-height: 1.15; font-weight: 800; letter-spacing: -0.03em;
    color: var(--cm-wheel-text);
  }
  .cm-title em { font-style: normal; color: var(--cm-lime); display: block; }
  .cm-sub {
    margin: 8px auto 0;
    font-size: 14.5px; line-height: 1.45;
    color: var(--cm-wheel-soft);
    max-width: 290px;
  }

  .cm-wheel-box {
    position: relative;
    width: min(76vw, 310px, 44dvh);
    aspect-ratio: 1;
    margin: 24px auto 26px;
  }
  #cmWheel { width: 100%; height: 100%; will-change: transform; }
  #cmWheel svg { width: 100%; height: 100%; display: block; overflow: visible; }

  .cm-seg-light { fill: var(--cm-seg-light); }
  .cm-seg-dark  { fill: var(--cm-seg-dark); }
  .cm-seg-sep   { stroke: var(--cm-seg-line); stroke-width: 1.2; }
  .cm-seg-label.alt { fill: var(--cm-seg-label-alt); }
  .cm-seg-label { fill: var(--cm-seg-label); font-family: var(--cm-font); font-weight: 800; font-size: 17px; }
  .cm-rim       { fill: var(--cm-rim); }
  .cm-rim-inner { fill: none; stroke: var(--cm-rim-inner); stroke-width: 2.5; }
  .cm-bulb      { fill: var(--cm-bulb-dim); transition: fill .15s; }
  .cm-bulb.on   { fill: var(--cm-bulb); }
  .cm-hub       { fill: var(--cm-hub); }
  .cm-hub-ring  { fill: none; stroke: var(--cm-seg-dark); stroke-width: 3; }
  .cm-hub-dot   { fill: var(--cm-hub-dot); }

  .cm-pointer {
    position: absolute; top: -6px; left: 50%;
    width: 28px; height: 28px;
    transform: translateX(-50%);
    transform-origin: 50% 15%;
    z-index: 3;
    filter: drop-shadow(0 2px 3px rgba(0,0,0,0.3));
  }
  .cm-pointer path { fill: var(--cm-pointer); }
  .cm-pointer.tick { animation: cmTick .12s ease-out; }
  @keyframes cmTick { 40% { transform: translateX(-50%) rotate(-12deg); } }

  .cm-cta {
    appearance: none; border: 0; cursor: pointer;
    width: 100%; display: block;
    padding: 18px 24px;
    border-radius: 16px;
    background: var(--cm-cta);
    color: var(--cm-cta-text);
    font: 800 17px var(--cm-font);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    transition: transform .1s ease, opacity .2s;
    -webkit-tap-highlight-color: transparent;
  }
  .cm-cta:active { transform: scale(0.98); }
  .cm-cta:disabled { opacity: .6; cursor: default; transform: none; }
  /* A disabled button whose only change is its label reads as a dead control, and the clicks land on the wheel behind
     it. The spin takes 5.4s, so the wait has to look like a wait: a turning ring, a progress cursor, and aria-busy so
     the state is not visual only. */
  .cm-cta.is-busy { cursor: progress; opacity: 1; position: relative; }
  /* A real element, not a pseudo-element: this style block may not contain a content string (the repo guard
     styleElementsNoTextChild forbids both quote characters there, because React entity-escapes them on the server and
     sets them raw on the client, which is the 11 December /pricing hydration failure). Absolutely positioned, not
     inline: an inline ring would shift the label 25px right for the duration, and a control that moves under the finger
     as it becomes busy is the same defect this fix is for. */
  .cm-cta .cm-spin-ring {
    display: none; position: absolute; left: 18px; top: 50%; margin-top: -8px;
    width: 15px; height: 15px;
    border: 2px solid rgba(11,11,11,0.25); border-top-color: var(--cm-cta-text);
    border-radius: 50%; animation: cm-spin .7s linear infinite;
  }
  .cm-cta.is-busy .cm-spin-ring { display: block; }
  @keyframes cm-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .cm-cta .cm-spin-ring { animation-duration: 2.4s; } }

  #cmResultSheet {
    background: var(--cm-sheet);
    color: var(--cm-ink);
    padding: 10px 22px max(22px, env(safe-area-inset-bottom));
    max-height: 70dvh;
    z-index: 9003;
  }
  #cmResultSheet .cm-handle { background: #DDE1EE; margin-bottom: 18px; }
  #cmResultSheet h2 { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; color: var(--cm-sheet-title); }
  .cm-win-box {
    margin: 16px 0 14px;
    padding: 18px 16px;
    border: 1.5px solid var(--cm-win-line);
    background: var(--cm-win-bg);
    border-radius: 18px;
  }
  .cm-win-label  { font-size: 15px; font-weight: 600; }
  .cm-win-amount { font-size: 44px; font-weight: 800; letter-spacing: -0.03em; line-height: 1.1; color: var(--cm-win-amount); margin: 4px 0 2px; }
  .cm-win-note   { font-size: 13.5px; color: var(--cm-muted); font-weight: 500; }
  .cm-perday { display: flex; align-items: baseline; justify-content: center; gap: 6px; }
  .cm-perday strong { font-size: 48px; line-height: 1; font-weight: 800; letter-spacing: -0.03em; }
  .cm-perday span { font-size: 18px; font-weight: 600; color: var(--cm-muted); }
  .cm-perday s { font-size: 18px; font-weight: 600; color: var(--cm-muted); margin-left: 6px; }
  .cm-renews { margin: 8px 0 10px; font-size: 14.5px; line-height: 1.4; color: var(--cm-muted); font-weight: 500; }
  .cm-renews b { color: var(--cm-ink); font-weight: 700; }
  .cm-timer-line { margin: 0 0 14px; font-size: 13.5px; font-weight: 700; color: var(--cm-urgent); font-variant-numeric: tabular-nums; }

  /* Timer bar */
  .cm-bar {
    position: fixed; top: 0; left: 0; right: 0; z-index: 8999;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: max(8px, env(safe-area-inset-top)) 16px 8px;
    background: var(--cm-bar-bg); border-bottom: 1px solid var(--cm-bar-line);
    font-family: var(--cm-font); color: var(--cm-ink);
    transform: translateY(-110%); transition: transform .4s ease;
  }
  .cm-bar.show { transform: none; }
  .cm-bar-label { font-size: 12px; font-weight: 700; }
  .cm-clock { display: flex; align-items: flex-start; gap: 4px; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .cm-clock b { display: block; font-size: 26px; line-height: 1; font-weight: 800; letter-spacing: -0.02em; }
  .cm-clock small { display: block; text-align: center; font-size: 10px; font-weight: 500; color: var(--cm-muted); margin-top: 2px; }
  .cm-clock i { font-style: normal; font-size: 22px; line-height: 1; font-weight: 800; }
  .cm-bar.urgent .cm-clock b, .cm-bar.urgent .cm-clock i { color: var(--cm-urgent); }
  .cm-bar-btn {
    border: 0; border-radius: 12px; padding: 13px 16px; cursor: pointer; white-space: nowrap;
    background: var(--cm-bar-btn); color: var(--cm-bar-btn-text);
    font: 800 13px var(--cm-font); letter-spacing: 0.04em; text-transform: uppercase;
  }
  .cm-bar-expired { display: none; font-size: 14px; font-weight: 700; }
  .cm-bar.expired .cm-bar-expired { display: block; }
  .cm-bar.expired .cm-bar-live, .cm-bar.expired .cm-bar-btn { display: none; }
  /* Server-reported state (offer ended, or the read failed): one plain line, and no wheel that cannot pay. */
  .cm-bar-note { display: none; font-size: 13px; font-weight: 600; line-height: 1.35; }
  .cm-bar.note .cm-bar-note { display: block; }
  .cm-bar.note .cm-bar-live, .cm-bar.note .cm-bar-expired, .cm-bar.note .cm-bar-btn { display: none; }

  /* Entry choice (owner 7 Dec): Try your luck / Use promo code. Same sheet look as the wheel sheet. */
  #cmChoiceSheet {
    background: var(--cm-wheel-sheet);
    color: var(--cm-wheel-text);
    padding: 10px 22px max(22px, env(safe-area-inset-bottom));
    z-index: 9001;
  }
  #cmChoiceSheet .cm-handle { background: rgba(255,255,255,0.35); }
  /* Issue #1515: the entry choice had no way out except its two buttons. This is the visible exit. */
  #cmChoiceSheet .cm-close-removed {
    position: absolute; top: 4px; right: 4px; width: 44px; height: 44px;
    display: inline-flex; align-items: center; justify-content: center;
    padding: 0; border: 0; background: transparent; color: rgba(255,255,255,0.75);
    cursor: pointer; border-radius: 999px;
  }
  #cmChoiceSheet .cm-close:hover { color: #fff; background: rgba(255,255,255,0.12); }
  #cmChoiceSheet .cm-close:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
  .cm-choice-btns { display: grid; gap: 12px; margin: 24px 0 4px; }
  .cm-cta.ghost { background: transparent; color: var(--cm-wheel-text); box-shadow: inset 0 0 0 2px rgba(255,255,255,0.6); }

  #cmConfetti { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 9010; }
`;

const CONFIG = {
  segments: [10, 30, 15, 25, 20, 40], // clockwise from top
  offer: 40,
  monthly: PLAN_PRICING.monthly.price_inr, // single source of truth, never hardcoded
  daysInMonth: PLAN_PRICING.monthly.duration_days,
  autoOpenDelayMs: 1200,
  offerMinutes: 10, // the offer really ends when the timer hits zero (owner, 14 Dec 2026: ten minutes, "wohi rakho")
  showOncePerUser: true, // add ?resetoffer to the URL to see it again
  checkoutUrl: null as string | null, // no separate checkout URL: the discount is applied by the order request, where the server re-validates the offer and sets the amount (src/app/api/billing/razorpay/order/route.ts). It is not a display-only value.
  spinMs: 5400,
  fullTurns: 6,
  storageKey: "cm_offer_v1",
};

/**
 * The bar's clock before the first 250ms tick paints, rendered from the same formatter and the same window the
 * ticker uses. It used to be hardcoded to 24 hr : 00 min, which kept flashing a 24-hour window on slow devices
 * long after the window became ten minutes (owner, 14 Dec 2026). Deriving it means it cannot disagree again.
 */
const INITIAL_COUNTDOWN = offerCountdown(CONFIG.offerMinutes * 60_000);

/* Signed-out fallback for the first payment: derived from the offer percent exactly as in the
   owner's HTML (round(799 x 0.6) = 479); signed-in amounts come from the server only. */
const GUEST_FIRST_MONTH_INR = Math.round(CONFIG.monthly * (1 - CONFIG.offer / 100));

export default function PricingOffer({
  authReady,
  accessToken,
  ownsPlan = false,
}: {
  authReady: boolean;
  accessToken: string | null;
  /**
   * The reader already holds a plan (the page's own eligibility answer). The discount is a first-purchase incentive:
   * it cannot be applied to a plan they own, and the only other thing on the page is an upgrade, which this offer is
   * not validated for. Offering it to a subscriber is offering a discount they cannot use on a plan they already have
   * (live walk, 18 Dec 2026: a Pro account on Monthly was shown "Unlock your personal plan!" over its own plan), so
   * the whole offer flow - bar, entry and sheet - does not run for them.
   */
  ownsPlan?: boolean;
}) {
  const started = useRef(false);
  /**
   * True once the server has told us this account has no live offer (expired, used, or the read failed).
   * ONE source of truth for that fact: it hides the bar's buttons through the `note` class on the bar and
   * takes the sheets out of the layout through `hidden`, so the page can never say "your offer has expired"
   * and offer a wheel in the same breath. A second CSS rule for the sheets is how the two drift apart.
   */
  const [offerLocked, setOfferLocked] = useState(false);
  /**
   * The offer could not be read. A money claim renders only when the row behind it was actually read (main, 19 Dec),
   * so in this state the bar carries its sentence and nothing else: no countdown, no "Get my plan", and no timer can
   * start one. Live on 81668d3a the page said "We could not load your discount just now. Regular prices apply." and
   * then rendered "40% off expires in 10 min : 00 sec" beside a Get my plan button, with no pricing_offers row behind
   * it at all - a reader in that state believes a discount that the checkout will not honour.
   */
  const [offerUnavailable, setOfferUnavailable] = useState(false);
  const offerUnavailableRef = useRef(false);
  const lockedRef = useRef(false);
  const startFired = useRef(false);
  // Read by the imperative flow, which is created once and must see the latest answer.
  const ownsPlanRef = useRef(ownsPlan);
  ownsPlanRef.current = ownsPlan;
  /**
   * True while the page has a checkout open. Razorpay's checkout is drawn over this page, so a drawer opening on top
   * of it would cover the payment screen - the one thing that must not happen (owner, 14 Dec, and 17 Dec: the drawer
   * belongs to the pricing visit, not to the payment).
   */
  const checkoutOpenRef = useRef(false);
  const startImpl = useRef<(token: string | null) => void>(() => {});
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = accessToken;

  useEffect(() => {
    if (started.current) return; // init once; the widget lives for the page's lifetime
    started.current = true;

    const $ = (id: string) => document.getElementById(id)!;
    // Guest fallback: first month from the offer percent; signed-in amounts come from the server only.
    const firstMonth = GUEST_FIRST_MONTH_INR;
    const fill = (k: string, v: string) =>
      document.querySelectorAll(`[data-cm="${k}"]`).forEach((el) => (el.textContent = v));
    // Displayed offer values. When the user is signed in, the server's issued offer replaces these.
    let current = { offer: CONFIG.offer, firstMonth, regular: CONFIG.monthly, offerId: null as string | null };
    const applyValues = (v: typeof current) => {
      fill("offer", String(v.offer));
    };
    applyValues(current);

    /* Whether this reader can still reach the wheel. The pricing page renders its own "Try your luck"
       entry from this, so the discount is reachable on demand after the once-per-session sheet has
       been dismissed. False once the server says the offer is spent, lapsed, or unreadable. */
    const announceEligible = (eligible: boolean) =>
      document.dispatchEvent(new CustomEvent("cm:offer-eligible", { detail: { eligible } }));

    /* Lifecycle hygiene: every listener, timer and animation frame below is paired in this effect's cleanup. */
    const swipeDisposers: Array<() => void> = [];
    const hapticSuccessTimers: Array<ReturnType<typeof setTimeout>> = [];
    let barHideTimer: ReturnType<typeof setTimeout> | undefined;
    let claimCloseTimer: ReturnType<typeof setTimeout> | undefined;
    let showResultTimer: ReturnType<typeof setTimeout> | undefined;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;
    let autoOpenTimer: ReturnType<typeof setTimeout> | undefined;
    let claimedRestoreTimer: ReturnType<typeof setTimeout> | undefined;
    let eligibleAutoOpenTimer: ReturnType<typeof setTimeout> | undefined;
    let resetOpenTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let startUnmounted = false;
    let rafSpin = 0;
    let rafConfetti = 0;

    // Signed-in state: server issues/validates the ONE offer per user.
    let isAuthed = false;
    let accessToken = "";

    const store = {
      get(): any {
        try {
          return JSON.parse(localStorage.getItem(CONFIG.storageKey) || "null");
        } catch (e) {
          return null;
        }
      },
      set(v: any) {
        try {
          localStorage.setItem(CONFIG.storageKey, JSON.stringify(v));
        } catch (e) {}
      },
      clear() {
        try {
          localStorage.removeItem(CONFIG.storageKey);
        } catch (e) {}
      },
    };
    if (/[?&]resetoffer\b/.test(location.search)) {
      // The once-per-session gate is gone (owner, 17 Dec 2026: the drawer opens on every pricing visit), so there is
      // no session key left to clear here - only the saved spin.
      store.clear();
    }

    /* Haptics: Vibration API on Android; hidden native switch on iOS 18+ Safari */
    const haptic = (() => {
      const canVibrate = typeof navigator.vibrate === "function";
      let label: HTMLLabelElement | null = null;
      if (!canVibrate) {
        label = document.createElement("label");
        label.setAttribute("aria-hidden", "true");
        label.style.display = "none";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.setAttribute("switch", "");
        label.appendChild(input);
        document.body.appendChild(label);
      }
      const tapIOS = () => {
        try {
          label && label.click();
        } catch (e) {}
      };
      return {
        tap(ms = 25) {
          canVibrate ? navigator.vibrate(ms) : tapIOS();
        },
        tick() {
          canVibrate ? navigator.vibrate(14) : tapIOS();
        },
        success() {
          if (canVibrate) navigator.vibrate([70, 70, 70, 70, 250]);
          else
        [0, 110, 220, 380].forEach((d) => {
          const t = setTimeout(tapIOS, d);
          hapticSuccessTimers.push(t);
        });
        },
      };
    })();

    /* Wheel */
    const N = CONFIG.segments.length,
      SLICE = 360 / N;
    const R_RIM = 110,
      R_SEG = 94,
      R_BULB = 102.5,
      R_LABEL = 64,
      BULBS = 18;
    const rad = (d: number) => ((d - 90) * Math.PI) / 180;
    const pt = (r: number, d: number) => [r * Math.cos(rad(d)), r * Math.sin(rad(d))];
    const f = (n: number) => n.toFixed(2);
    const SVG_NS = "http://www.w3.org/2000/svg";
    const wheel = $("cmWheel");
    const svgEl = document.createElementNS(SVG_NS, "svg");
    svgEl.setAttribute("viewBox", "-112 -112 224 224");
    const rim = document.createElementNS(SVG_NS, "circle");
    rim.setAttribute("class", "cm-rim");
    rim.setAttribute("r", String(R_RIM));
    svgEl.appendChild(rim);
    CONFIG.segments.forEach((val, i) => {
      const a0 = i * SLICE,
        mid = a0 + SLICE / 2;
      const [x0, y0] = pt(R_SEG, a0),
        [x1, y1] = pt(R_SEG, a0 + SLICE);
      const flip = mid > 90 && mid < 270 ? 180 : 0;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("class", i % 2 ? "cm-seg-light" : "cm-seg-dark");
      path.setAttribute(
        "d",
        `M0 0 L${f(x0)} ${f(y0)} A${R_SEG} ${R_SEG} 0 0 1 ${f(x1)} ${f(y1)} Z`
      );
      svgEl.appendChild(path);
      const g = document.createElementNS(SVG_NS, "g");
      g.setAttribute("transform", `rotate(${mid})`);
      const text = document.createElementNS(SVG_NS, "text");
      text.setAttribute("class", i % 2 ? "cm-seg-label alt" : "cm-seg-label");
      text.setAttribute("x", "0");
      text.setAttribute("y", String(-R_LABEL));
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("dominant-baseline", "middle");
      text.setAttribute("transform", `rotate(${flip} 0 ${-R_LABEL})`);
      text.textContent = `${val}%`;
      g.appendChild(text);
      svgEl.appendChild(g);
    });
    CONFIG.segments.forEach((_, i) => {
      const [x, y] = pt(R_SEG, i * SLICE);
      const sep = document.createElementNS(SVG_NS, "line");
      sep.setAttribute("class", "cm-seg-sep");
      sep.setAttribute("x1", "0");
      sep.setAttribute("y1", "0");
      sep.setAttribute("x2", f(x));
      sep.setAttribute("y2", f(y));
      svgEl.appendChild(sep);
    });
    const rimInner = document.createElementNS(SVG_NS, "circle");
    rimInner.setAttribute("class", "cm-rim-inner");
    rimInner.setAttribute("r", String(R_SEG + 1));
    svgEl.appendChild(rimInner);
    for (let i = 0; i < BULBS; i++) {
      const [x, y] = pt(R_BULB, (i * 360) / BULBS + 10);
      const bulb = document.createElementNS(SVG_NS, "circle");
      bulb.setAttribute("class", "cm-bulb");
      bulb.setAttribute("cx", f(x));
      bulb.setAttribute("cy", f(y));
      bulb.setAttribute("r", "3.4");
      svgEl.appendChild(bulb);
    }
    for (const [cls, r] of [
      ["cm-hub", 17],
      ["cm-hub-ring", 15],
      ["cm-hub-dot", 7],
    ] as const) {
      const hub = document.createElementNS(SVG_NS, "circle");
      hub.setAttribute("class", cls);
      hub.setAttribute("r", String(r));
      svgEl.appendChild(hub);
    }
    wheel.replaceChildren(svgEl);

    const bulbs = Array.from(wheel.querySelectorAll(".cm-bulb"));
    let step = 0,
      bulbTimer: ReturnType<typeof setInterval>;
    const runBulbs = (ms: number) => {
      clearInterval(bulbTimer);
      bulbTimer = setInterval(() => {
        step++;
        bulbs.forEach((b, i) => b.classList.toggle("on", (i + step) % 2 === 0));
      }, ms);
    };

    /* Drawers */
    const wheelSheet = $("cmWheelSheet"),
      resultSheet = $("cmResultSheet");
    const scrim = $("cmScrim"),
      scrim2 = $("cmScrim2");

    /* Every eligible visit opens the drawer, and it stands down when a pointerdown arrived first.
       The 18 Dec 2026 live walk is where this was found: the sheet was up on every pricing visit from 17 Dec, so a
       reader who tapped "Buy Monthly" while it was on screen hit the full-viewport scrim instead of the button. The
       first fix limited the automatic open to once per session; that was our rule, not the owner's, and it was the
       wrong instrument - it stopped the second visit's sheet rather than the sheet that lands on top of a tap already
       in flight. So the guard is the pointerdown: a tap that began before the sheet rendered is a tap the reader
       aimed at something else, and the sheet does not open over it. An explicit request (the page's own "Try your
       luck", a reset) is not a tap aimed at another control, so those still open it. */

    /* A closed sheet must leave the tab order and the accessibility tree. All three sat off-screen with
       aria-modal="true" and their buttons still focusable, so a keyboard reader could tab into a drawer that was not
       on screen and a screen reader was told three modal dialogs were open. inert + aria-hidden while closed,
       aria-modal only while open. */
    function setSheetState(sheet: Element, open: boolean) {
      sheet.classList.toggle("show", open);
      if (open) {
        sheet.removeAttribute("inert");
        sheet.removeAttribute("aria-hidden");
        sheet.setAttribute("aria-modal", "true");
      } else {
        sheet.setAttribute("inert", "");
        sheet.setAttribute("aria-hidden", "true");
        sheet.removeAttribute("aria-modal");
      }
    }

    /* The scrim's state is derived from the sheets, never tracked beside them: a scrim that outlives its sheet is a
       full-viewport blocker with nothing on it, which is the shape of the Buy Monthly no-op.
       "Open" is not enough (31 Dec 2026): the scrim covers the page only while the open sheet is really on the screen,
       so a sheet that did not slide in leaves the page usable. A browser that cannot say counts an open sheet as there. */
    const onScreen = new Set<Element>();
    let sheetWatch: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") sheetWatch = new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target)));
      syncScrim();
    });
    function syncScrim() {
      const covers = (...sheets: Element[]) =>
        sheets.some((s) => s.classList.contains("show")) && (!sheetWatch || sheets.some((s) => onScreen.has(s)));
      scrim.classList.toggle("show", covers(choiceSheet, wheelSheet));
      scrim2.classList.toggle("show", covers(resultSheet));
    }

    let angle = 0,
      spun = false,
      spinning = false;

    function openWheel() {
      if (lockedRef.current) return; // no live offer: this account cannot use the wheel
      syncSheetCentre();
      document.body.classList.add("cm-locked");
      document.body.style.overflow = "hidden";
      setSheetState(wheelSheet, true);
      syncScrim();
      runBulbs(600);
    }
    // Only closes after the spin (via Claim, or when the offer expires)
    function closeWheel() {
      if (!spun || spinning) return;
      setSheetState(wheelSheet, false);
      syncScrim();
      document.body.classList.remove("cm-locked");
      document.body.style.overflow = "";
      clearInterval(bulbTimer);
    }
    /* Entry choice: shown where the wheel used to auto-open. "Try your luck" opens the wheel exactly as before;
       "Use promo code" closes this sheet and tells the page to bring the promo box into view. */
    const choiceSheet = $("cmChoiceSheet");
    // Closed until something opens them: the markup must not ship three focusable modal dialogs.
    [choiceSheet, wheelSheet, resultSheet].forEach((sheet) => setSheetState(sheet, sheet.classList.contains("show")));
    syncScrim();
    [choiceSheet, wheelSheet, resultSheet].forEach((sheet) => sheetWatch?.observe(sheet));

    /* Centre the sheets on the pricing column instead of the viewport. The column is
       laid out inside the app shell's content area, so its centre and the viewport's
       centre differ (72px rail collapsed, 240px expanded, neither on mobile). Measured
       from the column itself rather than assumed from the rail width. */
    function syncSheetCentre() {
      const column = document.querySelector("[data-cm-align='pricing-column']");
      if (!column) return;
      const rect = column.getBoundingClientRect();
      if (!rect.width) return;
      const shift = Math.round(rect.left + rect.width / 2 - document.documentElement.clientWidth / 2);
      for (const el of [choiceSheet, wheelSheet, resultSheet]) {
        el?.style.setProperty("--cm-sheet-shift", `${shift}px`);
      }
    }
    window.addEventListener("resize", syncSheetCentre);

    /* Set by a pointerdown on the page before the automatic open has fired, and by nothing else. The sheet stands down
       when it is true, so a tap already aimed at a control is not swallowed by a scrim that appears under the reader's
       finger.
       Deliberately narrow: a pointerdown is the earliest event that precedes a click, so it is the only one that says
       "a tap was already on its way". Scroll, wheel, touchmove and keypress aim at nothing, and standing down on those
       would cost the reader the offer on a visit they only scrolled - the opposite of the defect this is fixing.
       Reset per page load, which is what "the visit" means here. */
    let pointerDownBeforeOpen = false;
    const notePointerDown = () => { pointerDownBeforeOpen = true; };
    document.addEventListener("pointerdown", notePointerDown, { capture: true, passive: true, once: true });

    /* The automatic open, and only that one: the timer path opens the sheet, a tap opens it through its own handler.
       An open checkout refuses it, and that refusal must not cost the reader the visit after it (the drawer belongs to
       the pricing visit, not to the payment). */
    function autoOpenChoice() {
      // Every eligible visit opens it, repeats included (founder's scope, 19 Dec): the offer is per visit, not per tab.
      // The old guard spent one open per tab through sessionStorage, so a reader who closed the sheet and came back to
      // pricing - from the nav, from an Apply, from a second tab's link - never saw it again.
      //
      // What it must not do is open on top of a tap that was already aimed at a control underneath it. The sheet
      // renders about a second after load with a full-viewport scrim, so a reader who taps Buy inside that window hits
      // the scrim instead of the button - the injury the 18 Dec walk found, seven visits of seven. A reader who has
      // already interacted with the page before the timer fires has committed to something else, so the automatic open
      // stands down and their tap lands. This is only the pre-render case: a tap that arrives while the sheet is up
      // hits the scrim, which hands a tap on Buy to Buy (passToBuy) and takes any other as the way out.
      //
      // The checkout refusal below is unchanged and must stay: an open checkout refuses the open, and a refusal does
      // not cost the reader the visit.
      if (pointerDownBeforeOpen) return;
      if (!openChoice()) return;
    }
    /** Returns whether a sheet opened. */
    function openChoice(): boolean {
      if (checkoutOpenRef.current) return false;
      // A subscriber has nothing to discount: no sheet, whether it was the timer or a tap that asked.
      if (ownsPlanRef.current) return false;
      // Already up: a Buy click that the scrim passed on asks for the drawer the reader is looking at.
      if (choiceSheet.classList.contains("show") || wheelSheet.classList.contains("show")) return true;
      syncSheetCentre();
      document.body.classList.add("cm-locked");
      document.body.style.overflow = "hidden";
      setSheetState(choiceSheet, true);
      syncScrim();
      // The offer had no analytics at all: every other surface on this page is instrumented and this one, the one the
      // rage clicks are about, was not. Without it "the wheel was not there" and "the wheel was there and nobody
      // touched it" are the same data point.
      phCapture("pricing_offer_shown", { surface: "choice", offer: CONFIG.offer });
      return true;
    }
    function closeChoice(keepLock: boolean) {
      setSheetState(choiceSheet, false);
      syncScrim();
      if (keepLock) return;
      document.body.classList.remove("cm-locked");
      document.body.style.overflow = "";
    }
    const onTryLuck = () => {
      haptic.tap();
      closeChoice(true);
      openWheel();
    };
    const onUsePromo = () => {
      haptic.tap();
      closeChoice(false);
      document.dispatchEvent(new CustomEvent("cm:use-promo"));
    };
    const tryLuckBtn = $("cmTryLuckBtn");
    const usePromoBtn = $("cmUsePromoBtn");
    tryLuckBtn.addEventListener("click", onTryLuck);
    usePromoBtn.addEventListener("click", onUsePromo);

    /* The pricing page's own entry, outside this widget's sheets: a click is an explicit request, so it
       reopens the choice even in a session that already saw it once. */
    const onPageTryLuck = () => openChoice();
    document.addEventListener("cm:try-luck", onPageTryLuck);

    /* The page owns the checkout, so it tells us when one is open. Without this the 1.2s timer can fire over a
       checkout a reader opened in the meantime. */
    const onCheckoutOpen = () => {
      checkoutOpenRef.current = true;
      // Buy was pressed through the scrim by a reader who already has the offer: the sheets make way for the payment.
      if (choiceSheet.classList.contains("show")) closeChoice(false);
      closeResult();
      closeWheel();
    };
    const onCheckoutClosed = () => { checkoutOpenRef.current = false; };
    document.addEventListener("cm:checkout-open", onCheckoutOpen);
    document.addEventListener("cm:checkout-closed", onCheckoutClosed);

    /* Two exits remain, both of them the reader's own: the two choices on the sheet, and a tap on the scrim
       above it (the sheet is a sibling of the scrim, so a click inside it never reaches the scrim handler; the
       target check keeps that true even if the markup nests them later). Escape still closes it for a keyboard.
       The X in the corner is gone - owner, 21 Dec 2026, on a screenshot of this sheet over the feed: "isko remove
       kardo, ye cross ko" - and it was the third exit added for #1515, so nothing here is a dead end. */
    /* A click aimed at Buy belongs to Buy (31 Dec 2026). The scrim used to take it and close the sheet, so the first
       press did nothing that the reader could see. The page answers it: it says what is missing, or it opens the
       payment. A click anywhere else on the scrim is still the exit above. */
    const passToBuy = (e: MouseEvent): boolean => {
      const buy = document.elementsFromPoint?.(e.clientX, e.clientY)
        .map((el) => el.closest<HTMLButtonElement>("button[data-plan-code]:not(:disabled)"))
        .find(Boolean);
      buy?.click();
      return Boolean(buy);
    };
    const onScrimClick = (e: MouseEvent) => {
      if (e.target !== scrim || passToBuy(e)) return;
      if (!choiceSheet.classList.contains("show")) return;
      closeChoice(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (!choiceSheet.classList.contains("show")) return;
      e.preventDefault();
      closeChoice(false);
    };
    scrim.addEventListener("click", onScrimClick);
    document.addEventListener("keydown", onKeyDown);

    const openResult = () => {
      if (lockedRef.current) return;
      syncSheetCentre();
      setSheetState(resultSheet, true);
      syncScrim();
    };
    const closeResult = () => {
      setSheetState(resultSheet, false);
      syncScrim();
    };

    const onResultScrimClick = (e: MouseEvent) => {
      if (!passToBuy(e)) closeResult();
    };
    scrim2.addEventListener("click", onResultScrimClick);

    function swipeToClose(el: HTMLElement, onClose: () => void) {
      let y0: number | null = null;
      const onTouchStart = (e: TouchEvent) => {
        if (el.scrollTop > 0 || spinning) return;
        y0 = e.touches[0].clientY;
      };
      const onTouchMove = (e: TouchEvent) => {
        if (y0 === null) return;
        el.style.transition = "none";
        el.style.transform = `translateY(${Math.max(0, e.touches[0].clientY - y0)}px)`;
      };
      const onTouchEnd = (e: TouchEvent) => {
        if (y0 === null) return;
        const dy = e.changedTouches[0].clientY - y0;
        el.style.transition = "";
        el.style.transform = "";
        if (dy > 90) onClose();
        y0 = null;
      };
      el.addEventListener("touchstart", onTouchStart, { passive: true });
      el.addEventListener("touchmove", onTouchMove, { passive: true });
      el.addEventListener("touchend", onTouchEnd);
      swipeDisposers.push(() => {
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
      });
    }
    swipeToClose(resultSheet, closeResult);

    /* Tell the page the offer was claimed (the pricing page listens for this) */
    const announceWith = (v: typeof current) =>
      document.dispatchEvent(
        new CustomEvent("cm:offer-claimed", {
          detail: { offer: v.offer, firstMonth: v.firstMonth, regular: v.regular, offerId: v.offerId },
        })
      );
    const announce = () => announceWith(current);

    /* ----- Countdown: the offer genuinely ends at zero ----- */
    const bar = $("cmBar");
    const barNote = $("cmBarNote");
    let timer: ReturnType<typeof setInterval> | null = null;

    /**
     * The server owns the offer. When it says the user's one offer is spent, or the read failed, the page says
     * so in one line and drops any displayed discount: showing 40% off that the charge will not honour is worse
     * than showing no offer, because the customer only finds out on the Razorpay sheet.
     */
    /**
     * `failure` carries why the read failed, for the one state that is a failure rather than an answer (main, 28 Dec
     * 2026): "network" for a throw, "http_<status>" for a non-OK answer. The banner was invisible in analytics - the
     * page said "we could not load your discount" and nothing counted it - so nobody could say whether a reader
     * arriving from a job saw full price rarely or always.
     */
    function showOfferState(kind: "expired" | "used" | "unavailable", failure?: string) {
      lockedRef.current = true;
      setOfferLocked(true);
      if (kind === "unavailable") {
        phCapture("pricing_offer_unavailable", { status: failure ?? "unknown" });
        offerUnavailableRef.current = true;
        setOfferUnavailable(true);
        // A timer already running is a countdown over an offer nobody read: it stops here, not at zero.
        if (timer) clearInterval(timer);
        timer = null;
      }
      announceEligible(false);
      // A page left open from before this state was known must not hand out a claim either.
      document.body.classList.remove("cm-locked");
      document.body.style.overflow = "";
      setSheetState(choiceSheet, false);
      setSheetState(wheelSheet, false);
      setSheetState(resultSheet, false);
      syncScrim();
      barNote.textContent =
        kind === "expired" ? "Your 40% offer has expired. Reload the page to spin again."
        : "We could not load your discount just now. Reload the page to try again.";
      bar.classList.remove("expired", "urgent");
      // Used means paid: the cards already show the price this account pays, so there is nothing to say about it.
      const note = kind !== "used" && !ownsPlanRef.current;
      bar.classList.toggle("show", note);
      bar.classList.toggle("note", note);
      setBarSpace(note);
      document.dispatchEvent(new CustomEvent("cm:offer-reset", { detail: { paid: kind === "used" } }));
    }

    function setBarSpace(on: boolean) {
      const h = on ? bar.offsetHeight : 0;
      document.documentElement.style.setProperty("--cm-bar-h", h + "px");
      document.body.style.paddingTop = on ? h + "px" : "";
    }

    function startTimer(expiresAt: number) {
      // No countdown without a row behind it. This is the one gate every path goes through - the restored local offer,
      // the server's own deadline, and the claim - so a failure that arrives first cannot be undone by a timer that
      // arrives second.
      if (offerUnavailableRef.current) return;
      if (timer) clearInterval(timer);
      bar.classList.remove("expired", "urgent");
      bar.classList.add("show");
      setBarSpace(true);
      const tick = () => {
        // A timer can outlive the nodes it writes to (29 Dec 2026). `$` is non-null-asserted, so a teardown between
        // two ticks threw "Cannot set properties of null" out of the component - it surfaced once a test kept the page
        // alive past the moment it unmounted, and a reader navigating away mid-countdown would hit it in production.
        // The interval is cleared on unmount below; this guard covers the tick already in flight.
        const left = Math.max(0, expiresAt - Date.now());
        const shown = offerCountdown(left);
        const set = (id: string, value: string) => {
          const node = document.getElementById(id);
          if (node) node.textContent = value;
        };
        set("cmMin", shown.primary);
        set("cmMinUnit", shown.primaryUnit);
        set("cmSec", shown.secondary);
        set("cmSecUnit", shown.secondaryUnit);
        fill("clock", shown.text);
        if (!bar.isConnected) {
          if (timer) clearInterval(timer);
          timer = null;
          return;
        }
        bar.classList.toggle("urgent", left < 60000);
        if (left <= 0) expire();
      };
      tick();
      timer = setInterval(tick, 250);
    }

    function expire() {
      if (timer) clearInterval(timer);
      const saved = store.get() || {};
      if (!isAuthed) store.set({ ...saved, expired: true });
      bar.classList.add("expired");
      setBarSpace(true);
      closeResult();
      spinning = false;
      closeWheel();
      // A lapsed offer can be spun again (the server reissues it), and Buy now needs one, so the wheel starts over.
      spun = false;
      spinLabel().textContent = "Spin";
      announceEligible(true);
      document.dispatchEvent(new CustomEvent("cm:offer-expired"));
      barHideTimer = setTimeout(() => {
        bar.classList.remove("show");
        setBarSpace(false);
      }, 5000);
    }

    const onBarClick = () => {
      haptic.tap();
      if (CONFIG.checkoutUrl) {
        location.href = CONFIG.checkoutUrl;
        return;
      }
      document.dispatchEvent(new CustomEvent("cm:get-plan"));
    };
    const cmBarBtnEl = $("cmBarBtn");
    cmBarBtnEl.addEventListener("click", onBarClick);

    const onClaimClick = () => {
      haptic.tap(35);
      /* The claim recorded nothing at all, so the funnel's "claimed" was inferred from a click on a button that
         fired no event. One event, on the claim, carrying the offer id when the reader has one: a signed-out spin
         is local and has none until they sign in and the page reads the offer back. */
      phCapture("offer_claimed", {
        surface: "result",
        offer: CONFIG.offer,
        offer_id: current?.offerId ?? null,
        signed_in: isAuthed,
      });
      if (CONFIG.checkoutUrl) {
        location.href = CONFIG.checkoutUrl;
        return;
      }
      // Signed-out visitors can spin locally but must sign in before the claim is honored.
      if (!isAuthed) {
        location.href = `/login?returnTo=${encodeURIComponent("/pricing")}`;
        return;
      }
      closeResult();
      claimCloseTimer = setTimeout(closeWheel, 150);
    };
    const cmClaimBtnEl = $("cmClaimBtn");
    cmClaimBtnEl.addEventListener("click", onClaimClick);

    /* Spin */
    const pointer = $("cmPointer"),
      spinBtn = $("cmSpinBtn") as HTMLButtonElement;
    // The ring is a child of the button, so writing the label with textContent would delete it - which is exactly what
    // happened on the live build: the class and aria-busy survived and the ring never rendered. The label has its own
    // node now, and a test asserts the ring element exists mid-spin rather than only the class.
    const spinLabel = () => spinBtn.querySelector(".cm-spin-label") as HTMLElement;
    const ease = (t: number) => 1 - Math.pow(1 - t, 4);

    function spin() {
      if (lockedRef.current) return;
      if (spun) {
        // A second click after the spin started is the behaviour the rage events record: the reader concluded the
        // first one did nothing. Counted separately so it is visible without a heatmap.
        phCapture("pricing_spin_clicked", { surface: "wheel", offer: CONFIG.offer, repeat: true });
        haptic.tap();
        openResult();
        return;
      }
      spun = spinning = true;
      phCapture("pricing_spin_clicked", { surface: "wheel", offer: CONFIG.offer, repeat: false });
      haptic.tap(35);
      spinBtn.disabled = true;
      spinBtn.classList.add("is-busy");
      spinBtn.setAttribute("aria-busy", "true");
      spinLabel().textContent = "Spinning…";
      runBulbs(110);

      const idx = CONFIG.segments.indexOf(CONFIG.offer);
      const mid = idx * SLICE + SLICE / 2;
      // Random jitter as in the owner's HTML; the wheel still lands inside the server-fixed offer
      // segment. CSPRNG, not Math.random (repo token guard).
      const jitter = (rand() - 0.5) * SLICE * 0.6;
      const start = angle;
      const target = start - (start % 360) + CONFIG.fullTurns * 360 + (360 - mid) + jitter;
      const dur = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1200 : CONFIG.spinMs;
      let lastSlice = Math.floor(start / SLICE),
        lastBuzz = 0;
      const t0 = performance.now();

      (function frame(now: number) {
        const t = Math.min(1, (now - t0) / dur);
        angle = start + (target - start) * ease(t);
        wheel.style.transform = `rotate(${angle}deg)`;
        const s = Math.floor(angle / SLICE);
        if (s !== lastSlice) {
          lastSlice = s;
          pointer.classList.remove("tick");
          void pointer.getBoundingClientRect();
          pointer.classList.add("tick");
          if (now - lastBuzz > 60) {
            haptic.tick();
            lastBuzz = now;
          }
        }
        if (t < 1) rafSpin = requestAnimationFrame(frame);
        else finish();
      })(t0);
    }

    const showResult = () => {
      showResultTimer = setTimeout(() => {
        spinning = false;
        haptic.success();
        openResult();
        confetti();
        // The result is where the offer id exists, so it travels here rather than on the click.
        phCapture("pricing_offer_shown", { surface: "result", offer: CONFIG.offer, offer_id: current?.offerId ?? null });
        spinBtn.disabled = false;
        spinBtn.classList.remove("is-busy");
        spinBtn.removeAttribute("aria-busy");
        spinLabel().textContent = "Claim my discount";
      }, 450);
    };

    // Server expiry uses expiresAt - serverNow, never the device clock alone.
    const serverDeadline = (o: { expiresAt: string; serverNow: string }) =>
      Date.now() + Math.max(0, new Date(o.expiresAt).getTime() - new Date(o.serverNow).getTime());

    async function finish() {
      runBulbs(250);
      if (isAuthed) {
        try {
          const res = await fetch("/api/billing/offer", {
            method: "POST",
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (res.ok) {
            const body = await res.json();
            const o = body?.offer;
            if (o && o.status === "active") {
              current = { offer: CONFIG.offer, firstMonth: o.discountedPaise / 100, regular: o.regularPaise / 100, offerId: o.id };
              applyValues(current);
              announce();
              startTimer(serverDeadline(o));
              showResult();
              return;
            }
            if (o && (o.status === "expired" || o.status === "used")) {
              spun = spinning = false;
              spinBtn.disabled = false;
              spinBtn.classList.remove("is-busy");
              spinBtn.removeAttribute("aria-busy");
              spinLabel().textContent = "Spin";
              closeResult();
              showOfferState(o.status);
              return;
            }
          }
          throw new Error(`offer issue failed: ${res.status}`);
        } catch {
          // Degrade gracefully: no claim, no discounted display; the user can retry.
          spun = spinning = false;
          spinBtn.disabled = false;
          spinBtn.classList.remove("is-busy");
          spinBtn.removeAttribute("aria-busy");
          spinLabel().textContent = "Spin";
          runBulbs(600);
          toast.error("Couldn't create your offer right now. Please try again.");
          return;
        }
      }
      const expiresAt = Date.now() + CONFIG.offerMinutes * 60000;
      store.set({ offer: CONFIG.offer, expiresAt });
      announce();
      startTimer(expiresAt);
      showResult();
    }
    spinBtn.addEventListener("click", spin);

    /* Confetti. Visual randomness comes from the CSPRNG (token guard forbids Math random). */
    const rand = (): number => {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] / 4294967296;
    };
    const canvas = $("cmConfetti") as HTMLCanvasElement,
      ctx = canvas.getContext("2d");
    function confetti() {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1,
        W = innerWidth,
        H = innerHeight;
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cs = getComputedStyle(document.documentElement);
      const colors = [1, 2, 3, 4, 5].map((i) => cs.getPropertyValue(`--cm-confetti-${i}`).trim());
      const burst = (x: number, dir: number) =>
        Array.from({ length: 80 }, () => ({
          x,
          y: H * 0.6,
          vx: dir * (rand() * 9 + 3),
          vy: -rand() * 16 - 6,
          w: 6 + rand() * 5,
          h: 9 + rand() * 7,
          rot: rand() * 360,
          vr: (rand() - 0.5) * 18,
          c: colors[(rand() * colors.length) | 0],
          round: rand() < 0.3,
        }));
      const parts = [...burst(0, 1), ...burst(W, -1)];
      const t0 = performance.now(),
        LIFE = 3800;
      (function draw(now: number) {
        const t = now - t0;
        ctx.clearRect(0, 0, W, H);
        ctx.globalAlpha = Math.max(0, 1 - t / LIFE);
        parts.forEach((p) => {
          p.vy += 0.4;
          p.vx *= 0.985;
          p.x += p.vx;
          p.y += p.vy;
          p.rot += p.vr;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate((p.rot * Math.PI) / 180);
          ctx.fillStyle = p.c;
          if (p.round) {
            ctx.beginPath();
            ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
            ctx.fill();
          } else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
          ctx.restore();
        });
        if (t < LIFE) rafConfetti = requestAnimationFrame(draw);
        else ctx.clearRect(0, 0, W, H);
      })(t0);
    }

    /* Checkout rejected the offer server-side (409): hide the bar, clear any saved spin. */
    const onRevoked = () => {
      announceEligible(false);
      if (timer) clearInterval(timer);
      store.clear();
      bar.classList.remove("show", "expired", "urgent");
      setBarSpace(false);
      spun = spinning = false;
      spinLabel().textContent = "Spin";
    };
    document.addEventListener("cm:offer-revoked", onRevoked);

    /* The plan answer is a separate read and can land after this flow started. A subscriber must not be left holding a
       discount they cannot use, so the page says so and everything the offer put on screen comes down. */
    const onSuppress = () => {
      if (autoOpenTimer !== undefined) clearTimeout(autoOpenTimer);
      if (eligibleAutoOpenTimer !== undefined) clearTimeout(eligibleAutoOpenTimer);
      if (claimedRestoreTimer !== undefined) clearTimeout(claimedRestoreTimer);
      setSheetState(choiceSheet, false);
      setSheetState(wheelSheet, false);
      setSheetState(resultSheet, false);
      syncScrim();
      document.body.classList.remove("cm-locked");
      document.body.style.overflow = "";
      bar.classList.remove("show", "expired", "urgent", "note");
      setBarSpace(false);
      announceEligible(false);
    };
    document.addEventListener("cm:offer-suppress", onSuppress);

    /* Start: signed-in users get the server's one offer; guests get the local flow. */
    const localStart = () => {
      // A signed-out reader can always spin: the offer is local until the claim sends them to login.
      announceEligible(true);
      const saved = store.get();
      if (saved && !saved.expired && saved.expiresAt > Date.now()) {
        spun = true;
        spinLabel().textContent = "Claim my discount";
        restoreTimer = setTimeout(() => {
          announce();
          startTimer(saved.expiresAt);
        }, 0);
      }
      autoOpenTimer = setTimeout(autoOpenChoice, CONFIG.autoOpenDelayMs);
    };
    startImpl.current = (token: string | null) => {
      if (!token) {
        localStart();
        return;
      }
      (async () => {
        isAuthed = true;
        accessToken = token;
        // Three attempts, not one (29 Dec 2026). The read used to be a single fetch with no timeout and no retry, and
        // its first non-OK answer was terminal for the whole page load: one transient 503 from the shared rate limiter
        // - or a 500, or a network throw - became the page's answer for its entire life, which is why a reader saw
        // "We could not load your discount just now" and it never cleared. Every one of those failures is exactly the
        // kind a second attempt a few hundred milliseconds later survives. The copy is honest and stays; what changes
        // is that one failure is no longer treated as the answer.
        const RETRY_DELAYS_MS = [300, 900];
        const RETRY_AFTER_CAP_MS = 2000;
        let res: Response | null = null;
        let lastFailure = "network";
        let retryAfterMs: number | null = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (attempt > 0) {
            // Retry-After is honoured but capped: a 30s wait is longer than a reader stays on the page, and the point
            // of the cap is that the strip must not appear while the page is still working.
            const delay = Math.min(retryAfterMs ?? RETRY_DELAYS_MS[attempt - 1], RETRY_AFTER_CAP_MS);
            retryAfterMs = null;
            await new Promise<void>((resolve) => {
              retryTimer = setTimeout(resolve, delay);
            });
            if (startUnmounted) return;
          }
          try {
            res = await fetch("/api/billing/offer", {
              headers: { Authorization: `Bearer ${accessToken}` },
            });
          } catch {
            res = null;
            lastFailure = "network";
            continue;
          }
          if (res.ok) break;
          lastFailure = `http_${res.status}`;
          // 401 means the token is not usable, so a retry cannot fix it and the page has its own signed-out path.
          if (res.status === 401) break;
          // A mocked or malformed answer may carry no headers at all; a throw here would escape the component instead
          // of becoming the failure the reader is told about.
          const header = Number(res.headers?.get?.("Retry-After"));
          retryAfterMs = Number.isFinite(header) && header > 0 ? header * 1000 : null;
        }
        if (startUnmounted) return;
        if (!res || !res.ok) {
          // 429 / 503 / BILLING_DISABLED / OFFER_UNAVAILABLE, after the last attempt. A signed-in page never falls back
          // to the local guest offer: that displayed 40% off while the order, fail-closed, charged the list price.
          showOfferState("unavailable", lastFailure);
          return;
        }
        const body = await res.json().catch(() => ({}));
        const o = body?.offer;
        if (o && o.status === "active") {
          current = { offer: CONFIG.offer, firstMonth: o.discountedPaise / 100, regular: o.regularPaise / 100, offerId: o.id };
          applyValues(current);
          spun = true;
          spinLabel().textContent = "Claim my discount";
          announceEligible(false); // a live offer already has its own entry in the bar
          claimedRestoreTimer = setTimeout(() => {
            announce();
            startTimer(serverDeadline(o));
          }, 0);
          // Already claimed: the bar shows the countdown and the drawer opens like every other visit, an Apply arrival
          // included. The return destination rides in the URL untouched, so the reader still goes back to the job after
          // paying. Opening the drawer on an Apply arrival was OUR call on 18 Dec, not the owner's: the observation
          // record holds no message from him ruling on it, and the comment that credited him was a lane's paraphrase.
          // A checkout that is already open is the one thing the drawer stays behind - openChoice refuses while it is
          // (14 Dec).
          autoOpenTimer = setTimeout(autoOpenChoice, CONFIG.autoOpenDelayMs);
          return;
        }
        if (o && o.status === "used") {
          // Paid with the offer. Her words (relayed 17 Dec, 20:15): "Anyone who has paid with the offer must not be
          // shown the drawer, the wheel or the promo option for it." So no drawer and no entry to reopen one - the
          // bar states it. The mechanism-aware drawer, where a wheel-spent reader still has the promo path, is a
          // separate change and is not in this one.
          showOfferState(o.status); // one offer per user, and this one is spent: say it, do not invite a spin
          return;
        }
        if (o && o.status === "expired") {
          // Lapsed without a payment, which means no paid order: offerStatus reports "used" whenever the reader has
          // one, so "expired" here can only be an unpaid lapse. The server reissues that row on the next issue call
          // (issue_pricing_offer rewrites a lapsed row for a user with no paid order), so "expired" is NOT "you have
          // had your spin" and the wheel must stay reachable - otherwise nothing ever calls the issue route and the
          // reissue is unreachable from the page. Only a consumed offer hides the wheel, and that arrives as "used".
          //
          // So: no expired banner, no offerLocked, and the page is told the reader IS eligible so its own entry keeps
          // rendering. The drawer opens with both choices, and the spin is what rewrites the row. An Apply arrival is
          // no exception; a checkout already on screen still keeps the drawer behind the entry through openChoice's
          // own guard.
          announceEligible(true);
          autoOpenTimer = setTimeout(autoOpenChoice, CONFIG.autoOpenDelayMs);
          return;
        }
        announceEligible(true);
        eligibleAutoOpenTimer = setTimeout(autoOpenChoice, CONFIG.autoOpenDelayMs); // no offer yet: eligible
      })();
    };

    /* Full reset: clears the saved spin and puts the wheel back to the start */
    function reset() {
      store.clear();
      if (timer) clearInterval(timer);
      bar.classList.remove("show", "expired", "urgent");
      setBarSpace(false);
      spun = spinning = false;
      angle = 0;
      wheel.style.transform = "rotate(0deg)";
      spinBtn.disabled = false;
      spinLabel().textContent = "Spin";
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      closeResult();
      document.dispatchEvent(new CustomEvent("cm:offer-reset"));
      resetOpenTimer = setTimeout(openWheel, 300);
    }

    (window as any).CareermonkeOffer = { open: openWheel, reset };

    return () => {
      scrim2.removeEventListener("click", onResultScrimClick);
      sheetWatch?.disconnect();
      window.removeEventListener("resize", syncSheetCentre);
      swipeDisposers.forEach((dispose) => dispose());
      cmBarBtnEl.removeEventListener("click", onBarClick);
      cmClaimBtnEl.removeEventListener("click", onClaimClick);
      spinBtn.removeEventListener("click", spin);
      tryLuckBtn.removeEventListener("click", onTryLuck);
      usePromoBtn.removeEventListener("click", onUsePromo);
      document.removeEventListener("cm:try-luck", onPageTryLuck);
      document.removeEventListener("cm:checkout-open", onCheckoutOpen);
      document.removeEventListener("cm:checkout-closed", onCheckoutClosed);

      scrim.removeEventListener("click", onScrimClick);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("cm:offer-revoked", onRevoked);
      document.removeEventListener("cm:offer-suppress", onSuppress);
      hapticSuccessTimers.forEach((t) => clearTimeout(t));
      if (barHideTimer !== undefined) clearTimeout(barHideTimer);
      if (claimCloseTimer !== undefined) clearTimeout(claimCloseTimer);
      if (showResultTimer !== undefined) clearTimeout(showResultTimer);
      if (restoreTimer !== undefined) clearTimeout(restoreTimer);
      if (autoOpenTimer !== undefined) clearTimeout(autoOpenTimer);
      if (claimedRestoreTimer !== undefined) clearTimeout(claimedRestoreTimer);
      if (eligibleAutoOpenTimer !== undefined) clearTimeout(eligibleAutoOpenTimer);
      if (resetOpenTimer !== undefined) clearTimeout(resetOpenTimer);
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      if (timer) clearInterval(timer);
      startUnmounted = true;
      cancelAnimationFrame(rafSpin);
      cancelAnimationFrame(rafConfetti);
      started.current = false;
    };
  }, []);

  // Start once the page's auth state is known (guest vs signed-in decides the flow).
  useEffect(() => {
    if (!authReady) return;
    if (ownsPlan) {
      // Whether this is the first render or an answer that arrived late, the outcome is the same: nothing to sell.
      document.dispatchEvent(new CustomEvent("cm:offer-suppress"));
    }
    if (startFired.current) return;
    startFired.current = true;
    if (ownsPlan) {
      // Nothing to sell them: no bar, no clock, no entry, no sheet. The page's own "Try your luck" entry renders from
      // the eligibility announcement, so it is told there is nothing to offer.
      document.dispatchEvent(new CustomEvent("cm:offer-eligible", { detail: { eligible: false } }));
      return;
    }
    startImpl.current(tokenRef.current);
  }, [authReady, ownsPlan]);

  return (
    <div id="cm-offer" data-cm-offer-locked={offerLocked ? "true" : undefined}>
      <style id="cm-offer-css">{OFFER_CSS}</style>
      {/* Layering for the pricing page's back link, in plain text: this block is not JSX, so a quoted attribute
          selector would reach the browser as &quot; and match nothing. Default is today's behaviour (above the
          offer scrim, which is what keeps the link reachable while the sheet is open); a browser that supports
          :has() instead keys it on the overlay's own state, so the link only sits on top while the sheet is up and
          an old browser keeps the drawer bug rather than losing the sheet fix. #cmScrim.show, not the body's
          cm-locked class: that class is not removed when the offer unmounts, so a reader who left with the sheet
          open would come back to a link stuck on top of the drawer. */}
      <style id="cm-back-link-layering">{`[data-testid=pricing-back-to-jobs] { z-index: 9001; }
@supports selector(:has(a)) {
  [data-testid=pricing-back-to-jobs] { z-index: auto; }
  body:has(#cmScrim.show) [data-testid=pricing-back-to-jobs] { z-index: 9001; }
}`}</style>
      <div className="cm-bar" id="cmBar" role="status">
        {!offerUnavailable && <div className="cm-bar-live">
          <div className="cm-bar-label">
            <span data-cm="offer"></span>% off expires in
          </div>
          <div className="cm-clock">
            <div>
              <b id="cmMin">{INITIAL_COUNTDOWN.primary}</b>
              <small id="cmMinUnit">{INITIAL_COUNTDOWN.primaryUnit}</small>
            </div>
            <i>:</i>
            <div>
              <b id="cmSec">{INITIAL_COUNTDOWN.secondary}</b>
              <small id="cmSecUnit">{INITIAL_COUNTDOWN.secondaryUnit}</small>
            </div>
          </div>
        </div>}
        <div className="cm-bar-expired">
          Your <span data-cm="offer"></span>% offer has expired
        </div>
        <div className="cm-bar-note" id="cmBarNote" role="status"></div>
        {!offerUnavailable && (
          <button className="cm-bar-btn" id="cmBarBtn" type="button">
            Get my plan
          </button>
        )}
      </div>
      <div className="cm-scrim" id="cmScrim" aria-hidden="true"></div>
      <section className="cm-sheet" id="cmChoiceSheet" role="dialog" aria-labelledby="cmChoiceTitle">
        <div className="cm-handle"></div>
        <h2 className="cm-title" id="cmChoiceTitle">
          Unlock your <em>personal plan!</em>
        </h2>
        <p className="cm-sub">Pick how you want your discount.</p>
        <div className="cm-choice-btns">
          {!offerLocked && (
            <button className="cm-cta" id="cmTryLuckBtn" type="button">
              Try your luck
            </button>
          )}
          <button className="cm-cta ghost" id="cmUsePromoBtn" type="button">
            Use promo code
          </button>
        </div>
      </section>
      <section className="cm-sheet" id="cmWheelSheet" role="dialog" aria-labelledby="cmTitle" hidden={offerLocked}>
        <h2 className="cm-title" id="cmTitle">
          Spin to unlock your <em>personal plan!</em>
        </h2>
        <p className="cm-sub">Your job-search plan is ready. Spin to reveal your personal offer 🎁</p>
        <div className="cm-wheel-box">
          <svg className="cm-pointer" id="cmPointer" viewBox="0 0 30 30" aria-hidden="true">
            <path d="M3 3 H27 L15 26 Z" />
          </svg>
          <div id="cmWheel" role="img" aria-label="Discount wheel"></div>
        </div>
        <button className="cm-cta" id="cmSpinBtn" type="button">
          <span className="cm-spin-ring" aria-hidden="true" />
          <span className="cm-spin-label">Spin</span>
        </button>
      </section>

      <div className="cm-scrim light" id="cmScrim2" aria-hidden="true"></div>
      <section className="cm-sheet" id="cmResultSheet" role="dialog" aria-labelledby="cmWinTitle" hidden={offerLocked}>
        <div className="cm-handle"></div>
        <h2 id="cmWinTitle">Woo hoo! 🥳</h2>
        <div className="cm-win-box">
          <div className="cm-win-label">You won a discount</div>
          <div className="cm-win-amount">
            <span data-cm="offer"></span>% off
          </div>
          <div className="cm-win-note">Applied automatically to every plan</div>
        </div>
        <p className="cm-timer-line">
          ⏱ Offer expires in <span data-cm="clock"></span>
        </p>
        <button className="cm-cta" id="cmClaimBtn" type="button">
          Claim my discount
        </button>
      </section>

      <canvas id="cmConfetti"></canvas>
    </div>
  );
    }
