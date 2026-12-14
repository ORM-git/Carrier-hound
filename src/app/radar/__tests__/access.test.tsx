// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ user: null as any, pro: false, definitive: true, hang: false, replace: vi.fn(), shell: null as any }));
vi.mock("next/navigation", () => {
  const router = { replace: h.replace };
  return { useRouter: () => router };
});
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="radar-globe" /> }));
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
});
describe("Radar route access stays closed", () => {
  it("redirects unauthenticated viewers without rendering globe", async () => {
    h.user = null;
    render(<RadarPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/login?returnTo=/radar"));
    expect(screen.queryByTestId("radar-globe")).toBeNull();
  });
  it("shows upgrade for confirmed Free user", async () => {
    render(<RadarPage />);
    await screen.findByTestId("upgrade");
    expect(screen.queryByTestId("radar-globe")).toBeNull();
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
  it("a confirmed Free reader still gets isPro={false}", async () => {
    render(<RadarPage />);
    await screen.findByTestId("upgrade");
    expect(h.shell?.isPro).toBe(false);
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

  it("renders only after confirmed Pro check", async () => {
    h.pro = true;
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
  });
  it("removes mounted globe on subscription downgrade", async () => {
    h.pro = true;
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
    h.pro = false;
    await act(async () => window.dispatchEvent(new Event("careermonke_pro_updated")));
    await screen.findByTestId("upgrade");
    expect(screen.queryByTestId("radar-globe")).toBeNull();
  });
});
