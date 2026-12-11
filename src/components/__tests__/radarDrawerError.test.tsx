// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  publicResult: null as null | (() => Promise<any>),
  resolve: null as null | ((value: { isPro: boolean }) => void),
  query: vi.fn(),
  unlock: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: () => new Promise(resolve => { h.resolve = resolve; }),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({
  auth: { getUser: async () => ({ data: { user: { id: "fixture" } } }),
    getSession: async () => ({ data: { session: { access_token: "fixture-only" } } }) },
  from: () => {
    const q: any = new Proxy({}, { get: (_t, key) => key === "then"
      ? (resolve: any, reject: any) => { h.query(); return (h.publicResult ? h.publicResult() : Promise.resolve({ data: [], count: 0, error: null })).then(resolve, reject); }
      : () => q });
    return q;
  },
}) }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/PaywallModal", () => ({ default: () => null }));
vi.mock("@/components/matcher/MatchScoreBadge", () => ({ default: () => null }));
vi.mock("@/components/RadarFlatMap", () => ({ default: () => null }));
vi.mock("@/lib/tracker/storage", () => ({ quickTrackJob: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("three", async importOriginal => {
  const real = await importOriginal<typeof import("three")>();
  return { ...real, WebGLRenderer: class {
    domElement = document.createElement("canvas");
    capabilities = { getMaxAnisotropy: () => 1 };
    setPixelRatio() {} setSize() {} render() {} dispose() {} forceContextLoss() {}
  } };
});
vi.mock("three/examples/jsm/controls/OrbitControls.js", () => ({ OrbitControls: class {
  target = { set() {}, copy() {} }; addEventListener() {} update() {} dispose() {}
} }));

import Radar from "../JobRadarGlobe";

const city = { id: "bangalore", name: "Bangalore", countryCode: "IN", region: "asia_pac", coordinates: [77.59, 12.97], totalCount: 1234, verifiedCount: 1200, topCompanies: ["Fixture"] };

beforeEach(() => {
  h.publicResult = null; h.resolve = null; h.query.mockReset(); h.unlock.mockReset();
  vi.stubGlobal("ResizeObserver", class { constructor() {} observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  const context2d: any = new Proxy({}, { get: (_t, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : key === "getImageData" ? () => ({ data: new Uint8ClampedArray(4) }) : () => {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((type: string) => type === "2d" ? context2d : null) as any);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/jobs/pro") { h.unlock(); return { ok: true, json: async () => ({ jobs: [] }) }; }
    return { ok: true, json: async () => ({ header: { totalActive: 1234, totalVerified: 1200, dataAsOf: "2026-11-28T00:00:00Z" }, countries: {}, cities: [city], totalJobs: 1234, worldwideRemote: { totalCount: 0, verifiedCount: 0 } }) };
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function openCity() {
  render(<Radar />);
  fireEvent.click(screen.getByRole("button", { name: /List$/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Bangalore.*IN/ }));
  await waitFor(() => expect(h.query).toHaveBeenCalledTimes(1));
}

describe("Radar drawer when the city job read fails", () => {
  it("shows a retry card instead of claiming the city has no openings", async () => {
    h.publicResult = async () => ({ data: null, count: null, error: { message: "Failed to fetch" } });
    await openCity();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/couldn.t load this city.s roles/i);
    expect(screen.getByRole("button", { name: /^Retry$/ })).toBeTruthy();

    expect(screen.queryByText(/No active openings match the current filter/)).toBeNull();
    expect(screen.queryByText(/Showing 0 of 0 roles/)).toBeNull();
    expect(screen.queryByText(/Roles unavailable/)).toBeTruthy();
  });

  it("does not print the board total as the list's Active figure after a failed read", async () => {
    h.publicResult = async () => ({ data: null, count: null, error: { message: "Failed to fetch" } });
    await openCity();
    await screen.findByRole("alert");
    // The telemetry total for this city is 1,234; it must not be presented as the drawer's own count.
    expect(screen.queryByText(/1,234 Active/)).toBeNull();
  });

  it("still shows the genuine empty state when the read succeeds with no rows", async () => {
    h.publicResult = async () => ({ data: [], count: 0, error: null });
    await openCity();
    expect(await screen.findByText(/No active openings match the current filter/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
