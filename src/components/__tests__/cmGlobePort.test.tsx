// @vitest-environment jsdom
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";

import { radarCityBucket } from "@/lib/geo/radarCityBucket";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The real extracted map, the same bytes the browser gets. A stub with empty geometry is not the asset. */
const WORLD_MAP = JSON.parse(
  readFileSync(path.join(process.cwd(), "public/globe/cm-world-map.json"), "utf8")
);

/**
 * The port has to be exercised, not mocked. #1882's board was four suites that never loaded a map,
 * so this test mounts the real component, runs the real runtime, and fails if the globe does not
 * build: a renderer that is never constructed, a canvas with no size, no pins, or a pin that does
 * not open the drawer are all failures here.
 *
 * Only three's WebGLRenderer is replaced, because jsdom has no GL context. Everything else in three
 * is the real library, and every other module the globe touches is the real one.
 */

const h = vi.hoisted(() => ({
  extraCity: null as any,
  renderers: [] as any[],
  renders: 0,
  fetched: [] as string[],
  drawerJobs: [
    { id: "job-1", title: "Senior Backend Engineer", company: "Verified Employer", location: "San Francisco", salaryText: null, applyUrl: null, verified: true, countryCode: "US", remoteScope: "onsite", remoteEligibility: "unrestricted", jobType: "full_time", sourceType: "ats", postedAt: "2026-12-11T00:00:00Z", discoveredAt: null, lastSeenAt: null, seniority: null },
  ],
}));

vi.mock("three", async (importOriginal) => {
  const real = await importOriginal<typeof import("three")>();
  class FakeRenderer {
    domElement = document.createElement("canvas");
    capabilities = { maxTextureSize: 4096, getMaxAnisotropy: () => 1 };
    setPixelRatio() {}
    getPixelRatio() {
      return 1;
    }
    setClearColor() {}
    setSize(w: number, h2: number) {
      this.domElement.width = w;
      this.domElement.height = h2;
    }
    render() {
      h.renders += 1;
    }
    dispose() {}
    forceContextLoss() {}
  }
  return {
    ...real,
    WebGLRenderer: function (this: any) {
      const r = new FakeRenderer();
      h.renderers.push(r);
      return r;
    } as any,
  };
});

const CITIES = [
  { id: "sf-bay", name: "San Francisco", countryCode: "US", region: "americas", coordinates: [-122.4194, 37.7749], totalCount: 31740, verifiedCount: 20000, topCompanies: [] },
  { id: "nyc", name: "New York", countryCode: "US", region: "americas", coordinates: [-74.006, 40.7128], totalCount: 24957, verifiedCount: 18000, topCompanies: [] },
  { id: "london", name: "London", countryCode: "GB", region: "europe", coordinates: [-0.1278, 51.5074], totalCount: 17942, verifiedCount: 12000, topCompanies: [] },
];

/**
 * jsdom has no 2D canvas, and the globe paints its dot texture onto one before it ever touches GL.
 * A no-op context keeps that painting real code with no pixels: the build, the geometry, the pins
 * and the render calls are all the component's own.
 */
function stub2dContext() {
  const gradient = { addColorStop() {} };
  const target: any = {
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createPattern: () => null,
    getImageData: (x: number, y: number, w: number, hh: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w * hh) * 4),
      width: w,
      height: hh,
    }),
    canvas: null,
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      return () => undefined;
    },
    set(obj, prop, value) {
      obj[prop] = value;
      return true;
    },
  });
}

beforeEach(() => {
  h.extraCity = null;
  h.renderers.length = 0;
  h.renders = 0;
  h.fetched.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      h.fetched.push(u);
      if (u.startsWith("/api/radar/jobs")) {
        return { ok: true, json: async () => ({ jobs: h.drawerJobs, hasNextPage: false, page: 1 }) } as any;
      }
      if (u.startsWith("/api/radar")) {
        return {
          ok: true,
          json: async () => ({
            header: { totalActive: 671871, totalVerified: 500000, dataAsOf: "2026-12-12T14:37:37Z" },
            cities: h.extraCity ? [...CITIES, h.extraCity] : CITIES,
            countries: {},
            worldwideRemote: { totalCount: 0, verifiedCount: 0 },
          }),
        } as any;
      }
      if (u.includes("cm-world-map.json")) {
        return { ok: true, json: async () => WORLD_MAP } as any;
      }
      return { ok: false, status: 404, json: async () => ({}) } as any;
    })
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement, kind: string) {
      if (kind !== "2d") return null;
      const ctx = stub2dContext();
      ctx.canvas = this;
      return ctx;
    },
  });
  vi.stubGlobal("requestAnimationFrame", (cb: any) => setTimeout(() => cb(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: any) => clearTimeout(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the ported globe builds and draws real cities", () => {
  it("constructs a renderer and renders frames", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(h.renderers.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(container.querySelector(".cm-globe-fallback")).toBeNull();
    await waitFor(() => expect(h.renders).toBeGreaterThan(0), { timeout: 4000 });
    const canvas = container.querySelector("canvas");
    expect(canvas).toBeTruthy();
    const fallback = container.querySelector(".cm-globe-fallback");
    expect(fallback?.textContent ?? null).toBeNull();
  }, 30000);

  it("reads the real aggregate and draws one pin per city", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(h.fetched.some((u) => u.startsWith("/api/radar"))).toBe(true), { timeout: 4000 });
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
  }, 30000);

  it("opens the drawer from a pin and lists the jobs the route returns", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    const pins = await waitFor(() => {
      const found = container.querySelectorAll<HTMLButtonElement>(".pin");
      expect(found.length).toBe(CITIES.length);
      return found;
    }, { timeout: 4000 });
    pins[0].click();
    const sent = await waitFor(() => {
      const url = h.fetched.find((u) => u.includes("/api/radar/jobs?city="));
      expect(url).toBeTruthy();
      return new URL(url as string, "http://localhost").searchParams.get("city") as string;
    }, { timeout: 4000 });
    // The route's own resolver, not a string written here: a slug would come back null and the
    // route would answer 400 UNKNOWN_CITY, which is the bug this test exists to catch.
    const bucket = radarCityBucket(sent);
    expect(bucket, `route would answer 400 for city=${sent}`).not.toBeNull();
    expect(bucket!.id).toBe("sf-bay");
    await waitFor(() => expect(container.textContent).toContain("Senior Backend Engineer"), { timeout: 4000 });
    expect(container.textContent).toContain("Verified Employer");
  }, 30000);

  it("sends a value the route accepts for every pin, multi-word cities included", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    for (let i = 0; i < CITIES.length; i++) {
      h.fetched.length = 0;
      container.querySelectorAll<HTMLButtonElement>(".pin")[i].click();
      const sent = await waitFor(() => {
        const url = h.fetched.find((u) => u.includes("/api/radar/jobs?city="));
        expect(url).toBeTruthy();
        return new URL(url as string, "http://localhost").searchParams.get("city") as string;
      }, { timeout: 4000 });
      const bucket = radarCityBucket(sent);
      expect(bucket, `${CITIES[i].name} would send city=${sent} and get 400`).not.toBeNull();
      expect(bucket!.name).toBe(CITIES[i].name);
    }
  }, 30000);

  it("does not draw a city the registry cannot open", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    h.extraCity = { name: "Dubai", countryCode: "AE", region: "mea", coordinates: [55.27, 25.2], totalCount: 900, verifiedCount: 10, topCompanies: [] };
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    expect(container.textContent).not.toContain("Dubai");
  }, 30000);
});
