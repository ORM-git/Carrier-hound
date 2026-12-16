// @vitest-environment jsdom
// Owner, 16 Dec 2026 (his photo at 390): the tour card covered the first card's score badge. The first card on a phone
// is taller than the room left under it, and the card used to be placed just under it anyway - which on a full-height
// card is the same overlap. When neither side fits, it now docks to the bottom of the viewport, clear of the badge zone
// at the top of the card. These two cases fail if the old placement comes back.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import JobsProductTour from "../JobsProductTour";

function stubViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
}

function rect(top: number, height: number): DOMRect {
  return { top, left: 12, width: 366, height, bottom: top + height, right: 378, x: 12, y: top, toJSON: () => ({}) } as DOMRect;
}

function mountTour(anchorRect: DOMRect) {
  const anchor = document.createElement("div");
  anchor.setAttribute("data-tour", "tour-score");
  anchor.getBoundingClientRect = () => anchorRect;
  document.body.appendChild(anchor);
  render(<JobsProductTour isActive onComplete={vi.fn()} onExit={vi.fn()} />);
  return anchor;
}

async function cardTop(): Promise<number> {
  const card = await waitFor(() => {
    const el = screen.getByRole("region");
    expect(el.style.top).not.toBe("");
    return el;
  });
  return parseInt(card.style.top, 10);
}

describe("the demo tour card at 390", () => {
  beforeEach(() => stubViewport(390, 844));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.querySelectorAll('[data-tour="tour-score"]').forEach((el) => el.remove());
  });

  it("docks to the bottom when the card is too tall for either side", async () => {
    // A first card that runs from 100 to 700: 138px below it, 88px above it, neither fits a 220px card.
    const anchor = mountTour(rect(100, 600));
    // 844 - 220 - 16: the bottom dock, 500px below the card's top edge, so the badge zone at the top stays clear.
    expect(await cardTop()).toBe(608);
    anchor.remove();
  });

  it("still sits directly under a short card when there is room", async () => {
    const anchor = mountTour(rect(150, 276));
    // 150 + 276 + 6 + 12: unchanged behaviour for a card that leaves room below it.
    expect(await cardTop()).toBe(444);
    anchor.remove();
  });
});
