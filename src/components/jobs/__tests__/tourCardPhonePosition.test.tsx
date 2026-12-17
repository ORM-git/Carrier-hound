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
    // The badge sits at the right edge of the phone card, so a ring drawn from its box plus a fixed outset overflowed
    // the screen by 58px and read as a cut-open highlight.
    const badge: Box = { top: 218, left: 322, width: 44, height: 56 };
    const apply: Box = { top: 390, left: 226, width: 90, height: 44 };
    const anchor = mountCard(badge, apply);
    await cardBox();
    const ring = document.querySelector('[data-tour-spotlight="true"]') as HTMLElement | null;
    expect(ring).not.toBeNull();
    const left = parseInt(ring!.style.left, 10);
    const width = parseInt(ring!.style.width, 10);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + width).toBeLessThanOrEqual(390);
    // ...and it still hugs the badge it points at rather than shrinking away from it.
    expect(left).toBeLessThanOrEqual(badge.left);
    expect(left + width).toBeGreaterThanOrEqual(badge.left + badge.width);
    anchor.remove();
  });

  it("at 390x400 keeps the whole card, button row included, inside the visible viewport", async () => {
    stubViewport(390, 400);
    // A viewport too short for the card in any of the spots around the anchor: whatever is chosen, the card's bottom
    // must still land inside the screen, because Exit and Next are the only way out of the tour.
    const badge: Box = { top: 150, left: 150, width: 44, height: 44 };
    const apply: Box = { top: 340, left: 100, width: 85, height: 44 };
    const anchor = mountCard(badge, apply);
    const placed = await cardBox();
    expect(placed.top).toBeGreaterThanOrEqual(16);
    expect(placed.bottom).toBeLessThanOrEqual(400 - 8);
    const region = screen.getByRole("region");
    expect(region.style.maxHeight).toContain("100dvh");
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
