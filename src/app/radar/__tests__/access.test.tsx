// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ user: null as any, pro: false, definitive: true, cachedPro: null as any, replace: vi.fn(), prewarm: vi.fn(), prewarmTexture: vi.fn(), proPending: null as null | Promise<void> }));
vi.mock("next/navigation", () => {
  const router = { replace: h.replace };
  return { useRouter: () => router };
});
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="radar-globe" /> }));
// The page warms the 3D chunk through this module while the entitlement read is in flight.
vi.mock("@/lib/radar/prewarm", () => ({ prewarmGlobeChunk: h.prewarm, prewarmGlobeTexture: h.prewarmTexture }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/billing/ProLockScreen", () => ({
  default: () => <div data-testid="upgrade" />,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => h.user }));
vi.mock("@/lib/billing/subscription", () => ({
  getCachedProAccessStatus: () => h.cachedPro,
  getProAccessStatus: async () => {
    if (h.proPending) await h.proPending;
    return { isPro: h.pro, isDefinitive: h.definitive };
  },
}));
import RadarPage from "../page";
afterEach(cleanup);
beforeEach(() => {
  h.user = { id: "fixture-owner" };
  h.pro = false;
  h.definitive = true;
  h.cachedPro = null;
  h.replace.mockReset();
  h.prewarm.mockReset();
  h.prewarmTexture.mockReset();
  h.proPending = null;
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
  });
  it("starts the 3D chunk while the entitlement read is still in flight, when the cache says Pro", async () => {
    h.pro = true;
    h.cachedPro = { isPro: true, isDefinitive: true };
    let release: () => void = () => {};
    h.proPending = new Promise<void>((r) => { release = r; });
    render(<RadarPage />);
    // still checking access, and the chunk has already been asked for
    await screen.findByText("Checking radar access...");
    await waitFor(() => expect(h.prewarm).toHaveBeenCalledTimes(1));
    // the default map texture starts alongside the chunk, not after it mounts
    expect(h.prewarmTexture).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("radar-globe")).toBeNull();
    await act(async () => { release(); });
    await screen.findByTestId("radar-globe");
  });

  it("never asks for the 3D chunk for a signed-out visitor", async () => {
    h.user = null;
    render(<RadarPage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/login?returnTo=/radar"));
    expect(h.prewarm).not.toHaveBeenCalled();
    expect(h.prewarmTexture).not.toHaveBeenCalled();
  });

  it("warms nothing for a signed-in Free visitor with no cached entitlement", async () => {
    render(<RadarPage />);
    await screen.findByTestId("upgrade");
    expect(h.prewarm).not.toHaveBeenCalled();
    expect(h.prewarmTexture).not.toHaveBeenCalled();
  });

  it("warms nothing when the cached entitlement says Free", async () => {
    h.cachedPro = { isPro: false, isDefinitive: true };
    render(<RadarPage />);
    await screen.findByTestId("upgrade");
    expect(h.prewarm).not.toHaveBeenCalled();
    expect(h.prewarmTexture).not.toHaveBeenCalled();
  });

  it("warms nothing when the cached entitlement is not definitive", async () => {
    h.cachedPro = { isPro: true, isDefinitive: false };
    h.definitive = false;
    render(<RadarPage />);
    await screen.findByTestId("radar-access-retry");
    expect(h.prewarm).not.toHaveBeenCalled();
    expect(h.prewarmTexture).not.toHaveBeenCalled();
  });

  it("warms the Pro path once for a returning Pro visitor whose cache says Pro", async () => {
    h.pro = true;
    h.cachedPro = { isPro: true, isDefinitive: true };
    render(<RadarPage />);
    await screen.findByTestId("radar-globe");
    expect(h.prewarm).toHaveBeenCalledTimes(1);
    expect(h.prewarmTexture).toHaveBeenCalledTimes(1);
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
