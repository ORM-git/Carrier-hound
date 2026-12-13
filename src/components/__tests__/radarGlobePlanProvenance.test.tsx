// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  rendererSizes: [] as Array<[number, number]>, resizeCallbacks: [] as Array<() => void>,
  resizeDisconnect: vi.fn(), observedContainer: null as HTMLElement | null,
  publicResult: null as null | (() => Promise<any>),
  resolve: null as null | ((value: { isPro: boolean }) => void),
  query: vi.fn(), unlock: vi.fn(), params: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => h.params }));
vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: () => new Promise(resolve => { h.resolve = resolve; }),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({
  auth: { getUser: async () => ({ data: { user: { id: "fixture" } } }),
    getSession: async () => ({ data: { session: { access_token: "fixture-only" } } }) },
  from: () => {
    const q: any = new Proxy({}, { get: (_t, key) => key === "then"
      ? (resolve: any) => { h.query(); return (h.publicResult ? h.publicResult() : Promise.resolve({ data: [{ id: "fixture-job", title: "Fixture role", company: "Masked", location: "Bangalore", apply_url: "#", verified: true }], count: 1, error: null })).then(resolve); }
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
    setPixelRatio() {} setSize(w: number, height: number) { h.rendererSizes.push([w, height]); } render() {} dispose() {} forceContextLoss() {}
  } };
});
vi.mock("three/examples/jsm/controls/OrbitControls.js", () => ({ OrbitControls: class {
  target = { set() {}, copy() {} }; addEventListener() {} update() {} dispose() {}
} }));
import Radar from "../JobRadarGlobe";
const FIXTURE_CARD = { id: "fixture-job", title: "Fixture role", company: "Masked", location: "Bangalore", applyUrl: "#", verified: true, countryCode: "IN", remoteScope: "onsite", remoteEligibility: "unrestricted", jobType: "full_time", salaryText: null, sourceType: "ats", postedAt: null, discoveredAt: null, lastSeenAt: null, seniority: null };

const city = { id: "bangalore", name: "Bangalore", countryCode: "IN", region: "asia_pac", coordinates: [77.59, 12.97], totalCount: 1, verifiedCount: 1, topCompanies: ["Fixture"] };
beforeEach(() => {
  h.rendererSizes = []; h.resizeCallbacks = []; h.observedContainer = null; h.resizeDisconnect.mockReset();
  vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { h.resizeCallbacks.push(cb); } observe(el: HTMLElement) { h.observedContainer = el; } disconnect() { h.resizeDisconnect(); } });
  h.publicResult = null; h.resolve = null; h.params = new URLSearchParams(); h.query.mockReset(); h.unlock.mockReset();
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
  const context2d: any = new Proxy({}, { get: (_t, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : key === "getImageData" ? () => ({ data: new Uint8ClampedArray(4) }) : () => {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((type: string) => type === "2d" ? context2d : null) as any);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/jobs/pro") { h.unlock(); return { ok: true, json: async () => ({ jobs: [{ id: "fixture-job", company: "Unlocked fixture", apply_url: "https://example.invalid/apply" }] }) }; }
    if (String(url).startsWith("/api/radar/jobs")) {
      // The drawer reads its rows from the server route, not from jobs_public in the browser.
      h.query();
      const raw: any = h.publicResult ? await h.publicResult() : { data: [FIXTURE_CARD] };
      const rows = raw.data ?? raw.jobs ?? [];
      return { ok: true, json: async () => ({ jobs: rows, hasNextPage: Boolean(raw.count && raw.count > rows.length), page: 1, isPaid: false }) };
    }
    return { ok: true, json: async () => ({ header: { totalActive: 1, totalVerified: 1, dataAsOf: "2026-11-28T00:00:00Z" }, countries: {}, cities: [city, { ...city, id: "delhi", name: "Delhi" }], totalJobs: 1, worldwideRemote: { totalCount: 0, verifiedCount: 0 } }) };
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function selectCity() {
  render(<Radar />);
  fireEvent.click(screen.getByRole("button", { name: /List$/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Bangalore.*IN/ }));
  await waitFor(() => expect(h.query).toHaveBeenCalledTimes(1));
}
describe("the Radar globe states no plan it does not know", () => {
  it("a non-definitive answer does not render the Free View lock", async () => {
    await selectCity();
    await act(async () => h.resolve!({ isPro: false, isDefinitive: false } as any));
    expect(screen.queryByText("Free View")).toBeNull();
  });

  it("a definitive Free answer still renders the Free View lock", async () => {
    await selectCity();
    await act(async () => h.resolve!({ isPro: false, isDefinitive: true } as any));
    expect(await screen.findByText("Free View")).toBeTruthy();
  });

  it("a definitive Pro answer renders no lock", async () => {
    await selectCity();
    await act(async () => h.resolve!({ isPro: true, isDefinitive: true } as any));
    expect(screen.queryByText("Free View")).toBeNull();
  });
});
