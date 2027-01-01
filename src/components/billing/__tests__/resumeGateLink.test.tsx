// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// One behaviour for every Resume entry point (main, 1 Jan 2027). A Free reader who clicks Resume anywhere lands on
// /pricing with the line that says why; a Pro reader goes where they asked; an answer that never came back fails open,
// because telling a paying Pro reader to buy what they own costs more than a Free reader seeing a page for a moment.
const mockAssign = vi.fn();
const mockGetSession = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: mockGetSession } }),
}));

const mockGetProAccessStatus = vi.fn();
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: (...a: any[]) => mockGetProAccessStatus(...a),
}));

import ResumeGateLink from "../ResumeGateLink";

describe("the Resume entry guard", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  let originalLocation: Location;

  beforeEach(() => {
    originalLocation = window.location;
    delete (window as any).location;
    (window as any).location = { href: "http://localhost:3000/jobs", pathname: "/jobs", search: "", assign: mockAssign };
    mockAssign.mockReset();
    mockGetSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "reader-1" } } } });
    mockGetProAccessStatus.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    container.remove();
    (window as any).location = originalLocation;
  });

  const mount = async () => {
    await act(async () => {
      root!.render(createElement(ResumeGateLink, { href: "/resume", "data-testid": "gate" } as any, "Resume"));
      await Promise.resolve();
      await Promise.resolve();
    });
    return container.querySelector<HTMLAnchorElement>('a[data-testid="gate"]')!;
  };

  const click = async (el: HTMLAnchorElement, init: Record<string, unknown> = {}) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
      await Promise.resolve();
    });
  };

  it("sends a Free reader to pricing with the reason instead of the route that bounces them", async () => {
    mockGetProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true });
    const link = await mount();
    await click(link);
    expect(mockAssign).toHaveBeenCalledWith("/pricing?next=%2Fresume&from=resume");
  });

  it("leaves a Pro reader's click to the link itself", async () => {
    mockGetProAccessStatus.mockResolvedValue({ isPro: true, isDefinitive: true });
    const link = await mount();
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      link.dispatchEvent(event);
      await Promise.resolve();
    });
    expect(event.defaultPrevented).toBe(false);
    expect(mockAssign).not.toHaveBeenCalled();
  });

  it("fails open when the answer never came back", async () => {
    mockGetProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false });
    const link = await mount();
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      link.dispatchEvent(event);
      await Promise.resolve();
    });
    expect(event.defaultPrevented).toBe(false);
    expect(mockAssign).not.toHaveBeenCalled();
  });

  it("fails open when there is no session to ask about", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    const link = await mount();
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      link.dispatchEvent(event);
      await Promise.resolve();
    });
    expect(event.defaultPrevented).toBe(false);
    expect(mockGetProAccessStatus).not.toHaveBeenCalled();
  });

  it("asks once, not on every hover", async () => {
    mockGetProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true });
    const link = await mount();
    await act(async () => {
      link.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }));
      link.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
      await Promise.resolve();
    });
    expect(mockGetSession).toHaveBeenCalledTimes(1);
  });
});
