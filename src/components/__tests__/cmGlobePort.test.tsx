// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
  failWebGL: false,
  agg503: 0,
  aggDelay: 0,
  mapDelay: 0,
  jobsDelay: 0,
  renderers: [] as any[],
  renders: 0,
  disposed: 0,
  added: [] as Array<{ target: any; type: string; fn: any }>,
  removed: [] as Array<{ target: any; type: string; fn: any }>,
  fetched: [] as string[],
  filterChanged: [] as any[][],
  drawerJobs: [
    { id: "job-1", title: "Senior Backend Engineer", company: "Company hidden", location: "San Francisco", salaryText: null, applyUrl: null, verified: true, countryCode: "US", remoteScope: "onsite", remoteEligibility: "unrestricted", jobType: "full_time", sourceType: "ats", postedAt: "2026-12-11T00:00:00Z", discoveredAt: null, lastSeenAt: null, seniority: null },
  ],
}));

// The globe's two filter controls both report through the one shared emitter; this test needs to see the call.
vi.mock("@/lib/analytics/filters", () => ({
  trackFilterChanged: (...args: any[]) => h.filterChanged.push(args),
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
    dispose() {
      h.disposed += 1;
    }
    forceContextLoss() {}
  }
  return {
    ...real,
    WebGLRenderer: function (this: any) {
      if (h.failWebGL) throw new Error("WebGL is not available");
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
  // Not in the design's original 23. The port used to drop these and understated the board by
  // 56,239 roles, so the fixture carries two of them now.
  { id: "washington-dc", name: "Washington DC", countryCode: "US", region: "americas", coordinates: [-77.0369, 38.9072], totalCount: 8412, verifiedCount: 6000, topCompanies: [] },
  { id: "pune", name: "Pune", countryCode: "IN", region: "apac", coordinates: [73.8567, 18.5204], totalCount: 3907, verifiedCount: 3000, topCompanies: [] },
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
  h.failWebGL = false;
  h.agg503 = 0;
  h.aggDelay = 0;
  h.mapDelay = 0;
  h.jobsDelay = 0;
  h.disposed = 0;
  h.added = [];
  h.removed = [];
  const proto = EventTarget.prototype as any;
  const origAdd = proto.addEventListener;
  const origRemove = proto.removeEventListener;
  proto.addEventListener = function (type: string, fn: any, opts?: any) {
    h.added.push({ target: this, type, fn });
    return origAdd.call(this, type, fn, opts);
  };
  proto.removeEventListener = function (type: string, fn: any, opts?: any) {
    h.removed.push({ target: this, type, fn });
    return origRemove.call(this, type, fn, opts);
  };
  const winAdd = window.addEventListener;
  const winRemove = window.removeEventListener;
  const own = (fn: any, bucket: any[]) => ({
    configurable: true,
    writable: true,
    value: function (this: any, type: string, cb: any, opts?: any) {
      bucket.push({ target: window, type, fn: cb });
      return fn.call(window, type, cb, opts);
    },
  });
  Object.defineProperty(window, "addEventListener", own(winAdd, h.added));
  Object.defineProperty(window, "removeEventListener", own(winRemove, h.removed));
  (globalThis as any).__restoreListeners = () => {
    proto.addEventListener = origAdd;
    proto.removeEventListener = origRemove;
    Object.defineProperty(window, "addEventListener", { configurable: true, writable: true, value: winAdd });
    Object.defineProperty(window, "removeEventListener", { configurable: true, writable: true, value: winRemove });
  };
  h.renderers.length = 0;
  h.renders = 0;
  h.fetched.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      h.fetched.push(u);
      if (u.startsWith("/api/radar/jobs")) {
        if (h.jobsDelay) await new Promise((r) => setTimeout(r, h.jobsDelay));
        return { ok: true, json: async () => ({ jobs: h.drawerJobs, hasNextPage: false, page: 1 }) } as any;
      }
      if (u.startsWith("/api/radar")) {
        if (h.aggDelay) await new Promise((r) => setTimeout(r, h.aggDelay));
        // The cold-aggregate answer: the server is building it for the first time.
        if (h.agg503 > 0) {
          h.agg503 -= 1;
          return { ok: false, status: 503, json: async () => ({ error: "warming" }) } as any;
        }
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
        if (h.mapDelay) await new Promise((r) => setTimeout(r, h.mapDelay));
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
  // jsdom has no layout: every box is 0x0, which would put the camera inside the sphere and hide
  // every pin. Give the stage and the root a real box so the projection is the one a browser runs.
  Element.prototype.getBoundingClientRect = function () {
    const el = this as HTMLElement;
    const isStage = el.id === "stage";
    const w = isStage ? 1440 : 1440;
    const h = isStage ? 820 : 900;
    return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: h, width: w, height: h, toJSON: () => ({}) } as DOMRect;
  };
  vi.stubGlobal("requestAnimationFrame", (cb: any) => setTimeout(() => cb(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: any) => clearTimeout(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  // next/link (the drawer and the account menu in the globe's header) unobserves on unmount, so the stub
  // needs it: without it every teardown threw "observer.unobserve is not a function".
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  (globalThis as any).__restoreListeners?.();
  vi.unstubAllGlobals();
});

/**
 * Listeners the globe added on its own elements or on window, i.e. the ones its teardown owes us.
 *
 * The header slot is excluded: it holds React-portalled controls (the plan link and the account menu), and
 * React attaches its own delegated listeners to any container it renders a portal into. Those belong to
 * React and leave with the React root, not with the globe's runtime. The hamburger that opens the drawer
 * lives in the ported header itself rather than in the slot, so the teardown below still covers it.
 */
function globeListeners() {
  const owned = (t: any) =>
    t === window ||
    t === document ||
    (t?.closest && t.closest(".cm-globe-root") && !t.closest("#cmHeaderActions"));
  return h.added.filter((l) => owned(l.target));
}


// The drawer must send the reader's access token: the route masks company, location and salary for a
// request that carries none, which is how every reader ended up seeing "Company hidden".
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: "test-token" } } }),
    },
  }),
}));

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

  it("opens the app's navigation drawer from the header's hamburger", async () => {
    // The globe's dark header is the only header on /radar now, so its hamburger has to open the same
    // drawer the white app bar opened on every other page (owner, 14 Dec).
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    const menuButton = container.querySelector("#menuBtn") as HTMLElement;
    expect(menuButton).toBeTruthy();
    expect(menuButton.getAttribute("aria-controls")).toBe("cm-radar-nav-drawer");

    const drawer = screen.getByLabelText("Mobile Navigation");
    expect(drawer.getAttribute("id")).toBe("cm-radar-nav-drawer");
    expect(drawer.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(menuButton);
    expect(drawer.getAttribute("aria-hidden")).toBe("false");
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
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
    // Row 191: a masked row says the company is hidden - the label a reader sees - and the word the product used
    // before 1 Jan 2027 never reaches them, in the body or in the link's own name. The negative stays on that old
    // word: widening it to the new label would assert the correct text is absent.
    expect(container.textContent).toContain("Company hidden");
    expect(container.outerHTML).not.toMatch(/verified employer/i);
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

  it("sends the reader's token, shows every fetched role, and prints no raw enum", async () => {
    h.drawerJobs = Array.from({ length: 12 }, (_, i) => ({
      id: `job-${i}`,
      title: `Role ${i}`,
      company: "Amazon",
      location: "Tel Aviv",
      remoteScope: "onsite",
      jobType: i < 2 ? "full-time" : "job",
      salaryText: null,
      verified: true,
      postedAt: "2026-12-13T04:00:00+00:00",
      domain: "amazon.com",
    })) as any;
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    container.querySelectorAll<HTMLButtonElement>(".pin")[0].click();
    await waitFor(() => expect(container.querySelectorAll("#jobs li.job").length).toBe(12), { timeout: 6000 });

    // 1. the token went with the request
    const call = (globalThis.fetch as any).mock.calls.find((c: any[]) => String(c[0]).includes("/api/radar/jobs"));
    expect(call?.[1]?.headers?.Authorization).toBe("Bearer test-token");
    // 2. twelve rows, and a line that claims only that
    expect(container.querySelector("#shShowing")?.textContent).toBe("12 roles shown");
    expect(container.textContent).not.toContain("of 31,740");
    // 3. the raw enum never reaches the page, and a real type still does
    const tags = Array.from(container.querySelectorAll("#jobs li.job .tags span")).map((t) => t.textContent);
    expect(tags).not.toContain("job");
    expect(tags).toContain("Full-time");
    // 4. the logo comes from the shared chain
    const img = container.querySelector("#jobs li.job .logo img") as HTMLImageElement | null;
    expect(img?.getAttribute("src")).toContain("unavatar.io/amazon.com");
    // 5. the whole card opens the role at the route the dashboard already links to, and the link carries
    //    only the opaque id - never the employer, which the mask may be hiding
    const link = container.querySelector("#jobs li.job a.joblink") as HTMLAnchorElement | null;
    expect(link?.getAttribute("href")).toBe("/job-detail?id=job-0");
    expect(link?.getAttribute("href")).not.toContain("amazon");
    // 6. the city in the drawer header opens the feed filtered to it, on the param /jobs reads today
    const cityLink = container.querySelector("#shCity a.citylink") as HTMLAnchorElement | null;
    expect(cityLink?.getAttribute("href")).toBe("/jobs?city=San%20Francisco");
    // 7. so does the drawer's "Explore all N jobs" button: it used to point at the marketing homepage
    //    in a new tab, which is not the feed the reader was promised
    const cta = container.querySelector("#shCta") as HTMLAnchorElement | null;
    expect(cta?.getAttribute("href")).toBe("/jobs?city=San%20Francisco");
    expect(cta?.getAttribute("target")).toBeNull();
    expect(cta?.textContent).toContain("Explore all");
  }, 30000);

  it("the header pill states the reader's plan and never claims Pro without one", async () => {
    // The pill shipped as a hardcoded "Pro", so a Free reader was told they were Pro in the radar header while
    // /jobs and /pricing said Free in the same session (owner report, 15 Dec).
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const pillOf = async (el: HTMLElement) => {
      const pill = await waitFor(() => {
        const found = el.querySelector('[data-testid="radar-header-pricing"]');
        expect(found).toBeTruthy();
        return found as HTMLAnchorElement;
      }, { timeout: 4000 });
      return pill;
    };

    const free = render(<CmGlobe isPro={false} />);
    const freePill = await pillOf(free.container);
    expect(freePill.textContent).toBe("Free");
    expect(freePill.getAttribute("data-plan")).toBe("free");
    expect(freePill.getAttribute("aria-label")).toContain("Free");
    free.unmount();

    const pro = render(<CmGlobe isPro={true} />);
    const proPill = await pillOf(pro.container);
    expect(proPill.textContent).toBe("Pro");
    expect(proPill.getAttribute("data-plan")).toBe("pro");
    pro.unmount();

    // No plan answer yet: the pill says nothing about a plan instead of defaulting to Pro.
    const unknown = render(<CmGlobe />);
    const unknownPill = await pillOf(unknown.container);
    expect(unknownPill.textContent).toBe("Plans");
    expect(unknownPill.getAttribute("data-plan")).toBe("unknown");
    unknown.unmount();
  }, 30000);

  it("with no city open the footer CTA opens the feed, not the marketing homepage in a new tab", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    const cta = container.querySelector("#shCta") as HTMLAnchorElement | null;
    // It shipped as href="https://careermonke.com" target="_blank" from the prototype: the globe's own way
    // into the feed sent a reader who had not picked a city to the marketing homepage in a new tab.
    expect(cta?.getAttribute("href")).toBe("/jobs");
    expect(cta?.getAttribute("target")).toBeNull();
  }, 30000);

  it("a pin clicked while the atlas is still painting opens the drawer and throws nothing", async () => {
    // The window this covers: the renderer exists, the scene is mid-build (the atlas bake is awaited in slices),
    // and a reader clicks a pin. select() used to copy an undefined city vector into the selection ring here and
    // throw out of the listener - invisible to the test body, which is why the run exited non-zero with every
    // test green. Errors thrown inside a listener reach the window, so they are collected and asserted here.
    const errors: unknown[] = [];
    const onErr = (e: any) => errors.push(e?.error ?? e?.message ?? e);
    window.addEventListener("error", onErr);
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(h.renderers.length).toBeGreaterThan(0), { timeout: 4000 });
    const pin = container.querySelectorAll<HTMLButtonElement>(".pin")[0];
    pin.click();
    await waitFor(() => expect(container.querySelector("#sheet")?.getAttribute("aria-hidden")).toBe("false"), { timeout: 4000 });
    expect(container.querySelector("#shCity")?.textContent).toContain("San Francisco");
    expect(pin.classList.contains("on")).toBe(true);
    await new Promise((r) => setTimeout(r, 120));
    window.removeEventListener("error", onErr);
    expect(errors).toEqual([]);
  }, 30000);

  it("draws every city the board returns, not only the design's original list", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    // Washington DC and Pune were both returned by /api/radar and both silently dropped before.
    const names = Array.from(container.querySelectorAll(".pin")).map((p) => p.getAttribute("aria-label") || "");
    expect(names.some((n) => n.startsWith("Washington DC"))).toBe(true);
    expect(names.some((n) => n.startsWith("Pune"))).toBe(true);
  }, 30000);

  it("does not draw a city the registry cannot open", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    h.extraCity = { name: "Dubai", countryCode: "AE", region: "mea", coordinates: [55.27, 25.2], totalCount: 900, verifiedCount: 10, topCompanies: [] };
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    expect(container.textContent).not.toContain("Dubai");
  }, 30000);

  it("disposes the renderer, stops the frame loop and removes every listener on unmount", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { unmount, container } = render(<CmGlobe />);
    await waitFor(() => expect(h.renders).toBeGreaterThan(0), { timeout: 4000 });
    expect(container.querySelectorAll(".pin").length).toBe(CITIES.length);

    // The header's hamburger is the page's only navigation control now that the app bar is gone from
    // /radar, so the component binds it - and has to unbind it with everything else.
    const owed = globeListeners();
    expect(owed.length).toBeGreaterThan(0);
    // The harness has to see window listeners, not just document and element ones: in jsdom window's
    // addEventListener is an own property, so a prototype patch alone would miss every one of them.
    expect(owed.filter((l) => l.target === window).map((l) => l.type).sort()).toEqual(["hashchange", "keydown"]);

    unmount();

    // 1. the renderer is disposed
    expect(h.disposed).toBeGreaterThan(0);
    // 2. no frame is requested after unmount
    const rendersAtUnmount = h.renders;
    await new Promise((r) => setTimeout(r, 120));
    expect(h.renders).toBe(rendersAtUnmount);
    // 3. every listener the globe added is gone, by the same target, type and callback
    const left = owed.filter(
      (a) => !h.removed.some((r) => r.target === a.target && r.type === a.type && r.fn === a.fn)
    );
    expect(left.map((l) => `${l.type}:${(l.target as any)?.id || (l.target as any)?.className || "?"}`)).toEqual([]);
  }, 30000);

  it("asks again while the aggregate is still warming instead of calling the device broken", async () => {
    h.agg503 = 1; // the first request after a deploy: the server is building the aggregate
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(h.renderers.length).toBeGreaterThan(0), { timeout: 12000 });
    expect(h.fetched.filter((u) => u.startsWith("/api/radar") && !u.includes("/jobs")).length).toBeGreaterThan(1);
    expect(container.querySelector(".cm-globe-fallback")).toBeNull();
    expect(container.textContent).not.toContain("Radar data unavailable");
  }, 30000);

  it("does not render the drawer into detached nodes when the route changes mid-fetch", async () => {
    h.jobsDelay = 300;
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container, unmount } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });
    container.querySelectorAll<HTMLButtonElement>(".pin")[0].click();
    await waitFor(() => expect(h.fetched.some((u) => u.includes("/api/radar/jobs"))).toBe(true), { timeout: 4000 });
    // Hold the drawer's own nodes: after unmount they are detached, so the only way to see a late write
    // is to keep the reference the component had.
    const showing = container.querySelector("#shShowing") as HTMLElement;
    const list = container.querySelector("#jobs") as HTMLElement;
    const showingAtUnmount = showing.textContent;
    const rowsAtUnmount = list.children.length;
    unmount();
    await new Promise((r) => setTimeout(r, 600));
    // The jobs arrived after the component was gone. Without the guard the drawer rewrites the list and
    // the "Showing N of M" line on nodes that no longer belong to any page.
    expect(showing.textContent).toBe(showingAtUnmount);
    expect(list.children.length).toBe(rowsAtUnmount);
  }, 30000);

  it("builds nothing when the route changes while the aggregate is in flight", async () => {
    h.aggDelay = 300;
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { unmount } = render(<CmGlobe />);
    unmount();
    await new Promise((r) => setTimeout(r, 600));
    expect(h.renderers.length).toBe(0);
    expect(h.renders).toBe(0);
  }, 30000);

  it("builds nothing when the route changes while the map is in flight", async () => {
    h.mapDelay = 300;
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { unmount } = render(<CmGlobe />);
    unmount();
    await new Promise((r) => setTimeout(r, 600));
    expect(h.renderers.length).toBe(0);
    expect(h.renders).toBe(0);
  }, 30000);

  it("builds nothing when the route changes before the data arrives", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { unmount } = render(<CmGlobe />);
    // The map and the aggregate are both still in flight here, which is the window a fast route change
    // lands in. The scene must not build itself afterwards against nodes that are already detached.
    unmount();
    await new Promise((r) => setTimeout(r, 250));
    expect(h.renderers.length).toBe(0);
    expect(h.renders).toBe(0);
    expect(globeListeners()).toEqual([]);
  }, 30000);

  it("filters on a chip click and still tears everything down afterwards", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { unmount, container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });

    const chip = container.querySelector<HTMLButtonElement>(".chip");
    expect(chip).toBeTruthy();
    chip!.click();
    // The filter path runs: the chip stays pressed and the rank list is rebuilt for every city.
    expect(chip!.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(container.querySelectorAll("#rank li").length).toBe(CITIES.length), { timeout: 4000 });
    // The teardown this test is about is the scene's, so the scene has to exist: the chip answers before the
    // globe is built now (that is the point of binding first), and unmounting earlier would test nothing.
    await waitFor(() => expect(h.renders).toBeGreaterThan(0), { timeout: 4000 });

    const owed = globeListeners();
    unmount();
    // React 18 keeps one delegated listener on document (selection tracking) for the root it renders into, and
    // it outlives the root. It is the renderer's, not the globe's, so it is not what this test is about; every
    // listener the globe binds is still required to be gone.
    const isReactDelegated = (a: { target: any; type: string }) => a.target === document && a.type === "selectionchange";
    const left = owed.filter(
      (a) => !isReactDelegated(a) && !h.removed.some((r) => r.target === a.target && r.type === a.type && r.fn === a.fn)
    );
    expect(left.map((l) => `${l.type}:${(l.target as any)?.id || (l.target as any)?.className || "?"}`)).toEqual([]);
    expect(h.disposed).toBeGreaterThan(0);
  }, 30000);

  it("reports a filter change when a sort tab is pressed, not only when a role chip is", async () => {
    // Measured 15 Dec: seven autocaptured presses on /radar's filter, sort and role controls produced no
    // filter_changed, because the sort tabs' handler never called the emitter - the chips did. Six of the seven
    // presses were these tabs.
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { unmount, container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });

    const tab = container.querySelector<HTMLButtonElement>('.tabs button[data-t="new"]');
    expect(tab).toBeTruthy();
    tab!.click();
    await waitFor(() => expect(h.filterChanged.length).toBeGreaterThan(0), { timeout: 2000 });
    expect(h.filterChanged.at(-1)).toEqual(["/radar", "tab:new"]);
    expect(tab!.getAttribute("aria-selected")).toBe("true");
    unmount();
  }, 30000);

  it("gives every pin the city it belongs to and keeps drawing frames", async () => {
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);
    await waitFor(() => expect(container.querySelectorAll(".pin").length).toBe(CITIES.length), { timeout: 4000 });

    // Each pin carries the index of the city it stands for, which is what the frame loop reads to
    // write its transform. That link is the half of the handoff jsdom can check: it has no layout, so
    // there is no real projection to compare against here. The composite position is verified on the
    // real page when the flag flips.
    const pins = Array.from(container.querySelectorAll<HTMLElement>(".pin"));
    expect(pins.map((p) => p.dataset.i)).toEqual(CITIES.map((_, i) => String(i)));
    expect(pins.every((p) => (p.getAttribute("aria-label") || "").length > 0)).toBe(true);

    // The loop keeps running rather than dying on its first frame.
    const first = h.renders;
    await waitFor(() => expect(h.renders).toBeGreaterThan(first + 2), { timeout: 6000 });
  }, 30000);

  it("draws the job heat from one texture sample, not a 24-hub loop per pixel", () => {
    // The heat field is a full-screen per-fragment pass. Summing 24 city hubs inside it cost 59 ms of
    // every frame at 1528x757 against 11 ms reading the baked texture, which is the lag the owner
    // reported. The loop must not come back.
    const src = readFileSync(path.join(process.cwd(), "src/components/radar/cmGlobe/runtime.ts"), "utf8");
    expect(src).not.toContain("for (int i = 0; i < 24; i++)");
    expect(src).not.toContain("uHubW");
    expect(src).toContain("uniform sampler2D uMap, uHeat");
    expect(src).toContain("bakeHeat");
  });

  it("shows the fallback and draws nothing when the device has no WebGL", async () => {
    h.failWebGL = true;
    const CmGlobe = (await import("@/components/radar/cmGlobe/CmGlobe")).default;
    const { container } = render(<CmGlobe />);

    await waitFor(() => expect(container.querySelector(".cm-globe-fallback")).toBeTruthy(), { timeout: 4000 });
    expect(container.querySelector(".cm-globe-fallback-detail")?.textContent).toMatch(/WebGL/i);
    const before = h.renders;
    await new Promise((r) => setTimeout(r, 120));
    expect(h.renders).toBe(before);
  }, 30000);
});
