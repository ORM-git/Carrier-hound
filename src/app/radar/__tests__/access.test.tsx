// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ user: null as any, pro: false, definitive: true, hang: false, replace: vi.fn(), shell: null as any, globe: null as any }));
vi.mock("next/navigation", () => {
  const router = { replace: h.replace };
  return { useRouter: () => router };
});
// Records the props the page hands the globe: the plan must reach the globe and the shell as one answer.
vi.mock("next/dynamic", () => ({ default: () => (props: any) => { h.globe = props; return <div data-testid="radar-globe" />; } }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children, ...rest }: any) => {
    h.shell = rest;
    return <div>{children}</div>;
  },
}));
vi.mock("@/components/billing/ProLockScreen", () => ({
  default: () => <div data-testid="upgrade" />,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => h.user }));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: async () => (h.hang ? new Promise(() => {}) : { isPro: h.pro, isDefinitive: h.definitive }),
}));
import RadarPage from "../page";
afterEach(cleanup);
beforeEach(() => {
  h.user = { id: "fixture-owner" };
  h.pro = false;
  h.definitive = true;
  h.hang = false;
  h.replace.mockReset();
  h.globe = null;
});
describe("Radar route access (owner, 14 Dec: the globe is free, the jobs behind it stay masked)", () => {
  it("redirects unauthenticated viewers without rendering globe", async () => {
    h.user = null;
    render(<RadarPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/login?returnTo=/radar"));
    expect(screen.queryByTestId("radar-globe")).toBeNull();
  });
  it("a confirmed Free reader gets the globe, not the lock", async () => {
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
    expect(screen.queryByTestId("upgrade")).toBeNull();
  });
  it("does not treat a non-definitive error as Free or Pro", async () => {
    h.definitive = false;
    render(<RadarPage />);
    await screen.findByTestId("radar-access-retry");
    expect(screen.queryByTestId("radar-globe")).toBeNull();
    expect(screen.queryByTestId("upgrade")).toBeNull();
    // The plan is unknown, so the shell must not paint a "Free" pill or an upgrade CTA.
    expect(h.shell?.isPro).toBeUndefined();
  });
  it("starts the map asset while the plan check is still in flight", async () => {
    // The globe's heaviest input does not depend on the answer, so it must not wait for it: the check
    // never answers here, and the map request still has to be seen.
    h.hang = true;
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: any) => {
      seen.push(String(url));
      return { ok: true, json: async () => ({}) } as any;
    }) as any;
    try {
      render(<RadarPage />);
      await waitFor(() => expect(seen.some((u) => u.includes("/globe/cm-world-map.json"))).toBe(true));
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("a confirmed Free reader is still isPro={false}, so nothing unlocks beyond the globe", async () => {
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
    expect(h.shell?.isPro).toBe(false);
    expect(h.globe?.isPro).toBe(false);
    expect(screen.queryByTestId("upgrade")).toBeNull();
  });
  it("a billing read that never settles turns into the retry state, not a permanent spinner", async () => {
    vi.useFakeTimers();
    try {
      h.hang = true;
      render(<RadarPage />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4100);
      });
      expect(screen.getByTestId("radar-access-retry")).toBeTruthy();
      expect(screen.queryByText(/Checking radar access/)).toBeNull();
      expect(screen.queryByTestId("upgrade")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders only after confirmed Pro check, and the globe gets the same answer the shell does", async () => {
    h.pro = true;
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
    expect(h.shell?.isPro).toBe(true);
    expect(h.globe?.isPro).toBe(true);
  });
  it("keeps the globe on subscription downgrade and re-reads the plan", async () => {
    // The globe is free now, so a downgrade must not throw the reader off the page. What changes is the plan
    // the page reports: the shell drops to Free, and the server re-masks the job rows on the next request
    // (masking is resolved per request by /api/radar/jobs, not by this page).
    h.pro = true;
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
    expect(h.shell?.isPro).toBe(true);
    h.pro = false;
    await act(async () => window.dispatchEvent(new Event("careermonke_pro_updated")));
    await waitFor(() => expect(h.shell?.isPro).toBe(false));
    expect(h.globe?.isPro).toBe(false);
    expect(screen.getByTestId("radar-globe")).toBeTruthy();
    expect(screen.queryByTestId("upgrade")).toBeNull();
  });
});
