// @vitest-environment jsdom
// Owner, 16 Dec 2026 (his photo at 390) and 17 Dec 2026 (his laptop photo): the tour card covered the score badge on a
// phone, and on a laptop the spotlight covered the middle of the card and the card sat on the Apply button. The rule
// these cases pin is geometric, not a number: the card never overlaps the badge it points at, and never overlaps the
// card's own Apply button, at any viewport. Each case fails if the placement goes back to a single fixed offset.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import JobsProductTour from "../JobsProductTour";

function stubViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
}

type Box = { top: number; left: number; width: number; height: number };
const box = ({ top, left, width, height }: Box): DOMRect =>
  ({ top, left, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

function mountCard(anchor: Box, apply?: Box) {
  const card = document.createElement("div");
  card.setAttribute("data-tour", "tour-score");
  card.getBoundingClientRect = () => box(anchor);
  if (apply) {
    const button = document.createElement("button");
    button.textContent = "Apply";
    button.getBoundingClientRect = () => box(apply);
    card.appendChild(button);
  }
  document.body.appendChild(card);
  render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
  return card;
}

function overlaps(a: { top: number; left: number; right: number; bottom: number }, b: Box) {
  return !(a.right <= b.left || b.left + b.width <= a.left || a.bottom <= b.top || b.top + b.height <= a.top);
}

async function cardBox() {
  const el = await waitFor(() => {
    const region = screen.getByRole("region");
    expect(region.style.top).not.toBe("");
    return region;
  });
  const top = parseInt(el.style.top, 10);
  const left = parseInt(el.style.left, 10);
  const width = parseInt(el.style.width, 10);
  // The measured height is the rendered height; jsdom reports 0, so fall back to the estimate the component uses.
  const height = el.getBoundingClientRect().height || 220;
  return { top, left, right: left + width, bottom: top + height, width, height };
}

describe("the demo tour card clears the cookie notice", () => {
  afterEach(() => {
    cleanup();
    document.getElementById("cm-cookie-notice")?.remove();
    document.querySelectorAll('[data-tour="tour-score"]').forEach((el) => el.remove());
  });

  it("at 390 keeps its bottom edge above the consent bar, which it cannot dismiss", async () => {
    // Owner, 18 Dec, measured live: the consent bar is fixed to the bottom and cannot be dismissed from the tour, and at
    // 390x844 it covered the button row - Next sat at y 793 and elementFromPoint returned the banner, so the first tap
    // of the demo tour did nothing. The card clears it by measuring it, so a taller banner moves the card with it.
    stubViewport(390, 844);
    const noticeHeight = 120;
    const notice = document.createElement("div");
    notice.id = "cm-cookie-notice";
    notice.getBoundingClientRect = () => box({ top: 844 - noticeHeight, left: 0, width: 390, height: noticeHeight });
    document.body.appendChild(notice);
    // An anchor low on the screen, so the placement wants the card near the bottom and the inset is what has to hold it.
    mountCard({ top: 700, left: 20, width: 350, height: 60 });
    // The card's own clamp is asserted rather than its rendered bottom: jsdom reports a zero-height card, so the real
    // overlap cannot be reproduced here and pretending otherwise would be a test that passes for the wrong reason. What
    // this pins is the wiring - the notice's height is in the inset the clamp uses - and the geometry is the live check.
    const region = await waitFor(() => {
      const el = screen.getByRole("region");
      expect(el.style.maxHeight).not.toBe("");
      return el;
    });
    expect(region.style.maxHeight, region.style.maxHeight).toContain(`${noticeHeight + 8}px`);
  });
});

describe("the demo tour card clears what it points at", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.querySelectorAll('[data-tour="tour-score"]').forEach((el) => el.remove());
  });

  it("at 390 keeps clear of the badge and of the Apply button under a full-height card", async () => {
    stubViewport(390, 844);
    // The phone card: badge top-right of a card that runs the full height, Apply in the card's action row.
    const badge: Box = { top: 182, left: 322, width: 44, height: 44 };
    const apply: Box = { top: 354, left: 231, width: 85, height: 44 };
    const anchor = mountCard(badge, apply);
    const placed = await cardBox();
    expect(overlaps(placed, badge)).toBe(false);
    expect(overlaps(placed, apply)).toBe(false);
    anchor.remove();
  });

  it("at 390 keeps the spotlight ring inside the viewport instead of letting it run off the edge", async () => {
    stubViewport(390, 844);
    // The badge sits at the right edge of the phone card. A ring drawn from its box plus a fixed outset measured 316 to
    // 448 on a 390 screen - 58px of it off the edge - and read as a cut-open highlight rather than a highlight.
    const badge: Box = { top: 218, left: 322, width: 44, height: 56 };
    const apply: Box = { top: 390, left: 226, width: 90, height: 44 };
    const anchor = mountCard(badge, apply);
    await cardBox();
    // Selected by the ring's own backdrop shadow, not by a marker attribute, so a component without the clamp reports
    // the overflow it measured rather than a missing selector.
    const ring = document.querySelector('div[style*="9999px"]') as HTMLElement | null;
    expect(ring, "the tour draws a spotlight ring").not.toBeNull();
    const left = parseInt(ring!.style.left, 10);
    const width = parseInt(ring!.style.width, 10);
    const right = left + width;
    expect({ left, right }).toEqual({ left, right: Math.min(right, 390) });
    expect(left).toBeLessThanOrEqual(badge.left);
    expect(right).toBeGreaterThanOrEqual(badge.left + badge.width);
    anchor.remove();
  });

  it("at 390 keeps the card's button row on screen when the card draws taller than the height it was placed with", async () => {
    stubViewport(390, 844);
    // The live frame: the card was measured at 160 while the placement ran, then reflowed to 219. The placement put it
    // at top 668 - the dock for a 160-tall card - and the card's bottom landed at 887, 43px past the fold, with Exit
    // and Next below it. So the height the card ends up drawing is what the bottom has to be judged against.
    const badge: Box = { top: 60, left: 322, width: 44, height: 56 };
    const apply: Box = { top: 150, left: 100, width: 85, height: 44 };
    const realRect = Element.prototype.getBoundingClientRect;
    let drawnHeight = 160;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if ((this as HTMLElement).getAttribute("role") === "region") {
        return box({ top: 0, left: 0, width: 358, height: drawnHeight });
      }
      return realRect.call(this);
    });
    const anchor = mountCard(badge, apply);
    const region = await waitFor(() => {
      const el = screen.getByRole("region");
      expect(el.style.top).not.toBe("");
      return el;
    });
    // Let the measured height settle: the first placement runs on the 220px estimate, then the measurement effect
    // reports 160 and the card is re-placed with it. That settled placement is the one the reader sees.
    await new Promise((resolve) => setTimeout(resolve, 60));
    const top = parseInt(region.style.top, 10);
    // The card reflows after the placement has been decided; nothing re-renders, so the placement keeps its height.
    drawnHeight = 219;
    const cap = /calc\(100dvh - (\d+)px - (\d+)px/.exec(region.style.maxHeight);
    const capHeight = cap ? 844 - parseInt(cap[1], 10) - parseInt(cap[2], 10) : null;
    const bottom = top + (capHeight === null ? drawnHeight : Math.min(drawnHeight, capHeight));
    expect(bottom).toBeLessThanOrEqual(844 - 8);
    anchor.remove();
  });

  it("at 1280 keeps clear of the badge and of the Apply button beside it", async () => {
    stubViewport(1280, 800);
    // The laptop card: the score badge in its own column, Apply to its left in the action row.
    const badge: Box = { top: 259, left: 706, width: 176, height: 120 };
    const apply: Box = { top: 413, left: 570, width: 120, height: 44 };
    const anchor = mountCard(badge, apply);
    const placed = await cardBox();
    expect(overlaps(placed, badge)).toBe(false);
    expect(overlaps(placed, apply)).toBe(false);
    anchor.remove();
  });

  it("at 1536 keeps clear of the badge and of the Apply button beside it", async () => {
    stubViewport(1536, 864);
    const badge: Box = { top: 259, left: 900, width: 176, height: 120 };
    const apply: Box = { top: 413, left: 700, width: 120, height: 44 };
    const anchor = mountCard(badge, apply);
    const placed = await cardBox();
    expect(overlaps(placed, badge)).toBe(false);
    expect(overlaps(placed, apply)).toBe(false);
    anchor.remove();
  });
});
