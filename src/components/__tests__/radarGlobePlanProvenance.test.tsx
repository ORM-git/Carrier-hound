// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  rendererSizes: [] as Array<[number, number]>, resizeCallbacks: [] as Array<() => void>,
  resizeDisconnect: vi.fn(), observedContainer: null as HTMLElement | null,
  publicResult: null as null | (() => Promise<any>),
  query: vi.fn(), unlock: vi.fn(), params: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => h.params }));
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
  h.publicResult = null; h.params = new URLSearchParams(); h.query.mockReset(); h.unlock.mockReset();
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
// The Radar globe takes the plan from the page (src/app/radar/page.tsx: getProAccessStatus -> access ===
// "pro"). It used to read the plan itself and treat a non-definitive answer as Pro, which is not a wrong
// label but a paid product given away by a network error: match score, posted date, salary, location and the
// apply link all unmasked for a Free reader (owner decision, 15 Dec). Unknown is not Pro; only a definite Pro
// answer renders the Pro shape. The page shows its retry screen instead of the globe while the answer is
// unknown, so this globe receives a definite answer in the app.
describe("the Radar globe renders the Pro shape only for a definite Pro answer", () => {
  async function selectCity() {
    fireEvent.click(screen.getByRole("button", { name: /List$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Bangalore.*IN/ }));
    await waitFor(() => expect(h.query).toHaveBeenCalledTimes(1));
  }

  it("an unknown answer stays locked instead of rendering the Pro shape", async () => {
    render(<Radar />);
    await selectCity();
    expect(await screen.findByText("Free View")).toBeTruthy();
  });

  it("a Free answer renders the Free View lock", async () => {
    render(<Radar isPro={false} />);
    await selectCity();
    expect(await screen.findByText("Free View")).toBeTruthy();
  });

  it("a Pro answer renders no lock", async () => {
    render(<Radar isPro={true} />);
    await selectCity();
    await waitFor(() => expect(screen.queryByText("Free View")).toBeNull());
  });
});

// Row 191: "Verified Employer" is the word the server puts in place of a hidden employer. The drawer printed it, so a
// masked row read as verified, and the label went away when the row became real on Pro.
describe("a hidden employer is called hidden", () => {
  const masked = { data: [{ ...FIXTURE_CARD, company: "Verified Employer", verified: false }] };
  const open = async (isPro: boolean) => {
    h.publicResult = async () => masked;
    const view = render(<Radar isPro={isPro} />);
    fireEvent.click(screen.getByRole("button", { name: /List$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Bangalore.*IN/ }));
    await screen.findByText("Fixture role");
    return view.container;
  };

  it("Free: the drawer says Company hidden, and never the mask word", async () => {
    const drawer = await open(false);
    expect(screen.getByText("Company hidden")).toBeTruthy();
    expect(drawer.innerHTML).not.toMatch(/verified (employer|company)/i);
  });

  it("Pro: the same row shows its employer", async () => {
    await open(true);
    expect(await screen.findByText("Unlocked fixture")).toBeTruthy();
  });
});
