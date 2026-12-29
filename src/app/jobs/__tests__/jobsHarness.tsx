/**
 * Shared jsdom harness that mounts the real /jobs page with only its data boundaries mocked
 * (jobs transport, auth, Pro status, tracker, profile). FIXTURE data only: no network, no Supabase.
 *
 * Usage in a test file (vi.mock calls must live in the test file, so they are re-exported as factories):
 *   vi.mock("@/lib/jobs/service", jobsServiceMock);
 *   ...
 */
import { act } from "react";
import { vi } from "vitest";
import type { GetJobsResult, LiveJob } from "@/lib/jobs/service";
import { funnelMock as funnelSurface } from "@/lib/analytics/__tests__/funnelMock";

export type Transport = (opts: any) => Promise<GetJobsResult>;

export const h = {
  /** Opt-in for the save path: the tracker write the page performs when a reader saves a job. */
  allowTrackerWrites: false,
  /** The page's own auth listener, captured by supabaseClientMock so a test can fire it. */
  authCallback: null as null | ((event: string, session: any) => void),
  user: null as null | { id: string; email: string },
  isPro: false,
  /** Whether the billing read is definitive. false models the unknown state (owner P0 9 Dec). */
  proDefinitive: true,
  apps: [] as any[],
  /** The tracker read could not answer (the server answer is missing). Distinct from `apps: []`, which is a real empty
   *  tracker - the page must not describe the two the same way (23 Dec). */
  trackerReadFailed: false,
  prefs: null as any,
  /** The tracker read itself, so a test can make it fail while the rows it last returned stay on screen. */
  trackerRead: null as null | (() => Promise<any>),
  /** The preferences read itself, when a test needs to hold it open or watch when it is issued. */
  prefsRead: null as null | ((id: string) => Promise<any>),
  /** The tier read itself, for the same reason: a test can hold billing open or make it never answer. */
  proRead: null as null | (() => Promise<any>),
  transport: (async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null })) as Transport,
  byId: (async () => null) as (id: string, isPro: boolean) => Promise<LiveJob | null>,
  /** When true, a null from byId reads as "masked" (withheld) instead of "missing". */
  byIdMasked: false,
  calls: [] as any[],
  /** The resume profile read. Default resolves null; a test can make it hang to prove the gate does not wait. */
  candidateProfile: (async () => null) as () => Promise<any>,
  /** The Supabase session. Default null (signed out), which is what every existing fixture expects. */
  session: null as null | { access_token: string },
  desktop: false,
  router: { replace: vi.fn(), push: vi.fn(), back: vi.fn(), prefetch: vi.fn() },
};

export function resetHarness() {
  // The tracker write door is default-off, and a default that a reset does not restore is a door a test leaves open for
  // the rest of the file: the mock then stops throwing, and the failure reads as a passing test. Closing it here scopes
  // an opt-in to the test that opted in, by construction rather than by everyone remembering an afterEach.
  h.allowTrackerWrites = false;
  h.user = null;
  h.isPro = false;
  h.proDefinitive = true;
  h.apps = [];
  h.trackerReadFailed = false;
  h.prefs = null;
  h.trackerRead = null;
  h.prefsRead = null;
  h.proRead = null;
  h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null });
  h.byId = async () => null;
  h.byIdMasked = false;
  h.calls = [];
  h.candidateProfile = async () => null;
  h.session = null;
  h.desktop = false;
  h.router.replace.mockReset();
  h.router.push.mockReset();
  io.instances.length = 0;
  // The demo tour's suppression is session-scoped since 19 Dec (a dismissal no longer kills it for the life of the
  // browser). jsdom keeps one sessionStorage for the whole file, so without this every test after the first would
  // start with the tour already dismissed - which reads as "the tour never opens" rather than as a leaked marker.
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.clear();
    } catch {}
  }
}

// --- module factories (pass to vi.mock in the test file) ---
export const jobsServiceMock = async () => {
  const actual = await vi.importActual<typeof import("@/lib/jobs/service")>("@/lib/jobs/service");
  return {
    ...actual,
    getLiveJobs: (opts: any) => {
      h.calls.push(opts);
      return h.transport(opts);
    },
    getLiveJobById: (id: string, isPro: boolean) => h.byId(id, isPro),
    // The detail view reads through the discriminated form: a null from the fixture is "missing" unless a test
    // says otherwise, which keeps every existing byId fixture behaving exactly as it did.
    readLiveJobById: async (id: string, isPro: boolean) => {
      const job = await h.byId(id, isPro);
      if (job) return { status: "found" as const, job };
      return h.byIdMasked ? { status: "masked" as const } : { status: "missing" as const };
    },
  };
};
export const sessionMock = async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return { ...actual, getAuthUser: async () => h.user, getUserPreferences: (id: string) => (h.prefsRead ? h.prefsRead(id) : Promise.resolve(h.prefs ?? null)) };
};
export const billingMock = () => ({
  getProAccessStatus: async () =>
    h.proRead ? h.proRead() : { isPro: h.isPro, isDefinitive: h.proDefinitive },
});
export const trackerMock = async () => {
  const actual = await vi.importActual<typeof import("@/lib/tracker/storage")>("@/lib/tracker/storage");
  return {
    ...actual,
    getTrackedApplications: async () => (h.trackerRead ? h.trackerRead() : h.apps),
    // The read the jobs page draws from since 23 Dec: it answers the flag as well as the rows, which is what lets a cell
    // prove the page tells a failed read apart from an empty tracker. `h.trackerRead` still wins when a cell sets it, so
    // a cell can make the read throw as well as fail quietly.
    readTrackedApplications: async () => ({
      apps: h.trackerRead ? await h.trackerRead() : (h.apps ?? []),
      readFailed: Boolean(h.trackerReadFailed),
    }),
    // Writes stay blocked by default: a test that only reads must not be able to change the tracker by accident. A test
    // that asserts what a SAVE reports sets h.allowTrackerWrites, which is the smallest door that lets the real handler
    // run its own branch.
    addApplicationToTracker: vi.fn(async (record: any) => {
      if (!h.allowTrackerWrites) throw new Error("FIXTURE: tracker writes are not allowed in tests");
      h.apps = [...(h.apps || []), { id: `tracked-${record?.jobId}`, jobId: record?.jobId, stage: record?.stage ?? "saved" }];
    }),
    removeApplicationFromTracker: vi.fn(),
    // The page's undo path: clear the applied mark by deleting the same record. Keep h.apps in step so a test can
    // assert both the call and the state the page re-reads afterwards.
    deleteApplicationFromTracker: vi.fn(async (id: string) => {
      h.apps = (h.apps || []).filter((a: any) => a.id !== id);
    }),
    updateApplicationStage: vi.fn(),
    quickTrackJob: vi.fn(),
  };
};
export const resumeStorageMock = async () => {
  const actual = await vi.importActual<typeof import("@/lib/resume/storage")>("@/lib/resume/storage");
  return { ...actual, getCandidateProfile: async () => h.candidateProfile() };
};
export const navigationMock = () => ({
  useRouter: () => h.router,
  usePathname: () => (typeof window !== "undefined" ? window.location.pathname : "/jobs"),
  useSearchParams: () => new URLSearchParams(window.location.search),
});
export const funnelMock = () => funnelSurface();
export const supabaseClientMock = () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: h.session }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      // Captured so a test can deliver the event auth really delivers when a session appears after the first paint.
      // The page re-reads getAuthUser() on it (jobs/page.tsx:1500), which is the mid-render user-id change the
      // search_performed dedupe has to survive.
      onAuthStateChange: (cb: (event: string, session: any) => void) => {
        h.authCallback = cb;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
    from: () => {
      throw new Error("FIXTURE: no database access from the jobs page tests");
    },
  }),
});

// --- browser stand-ins ---
type IOEntry = { cb: IntersectionObserverCallback; els: Element[]; disconnected: boolean };
export const io = {
  instances: [] as IOEntry[],
  /** Fires every live observer that watches the sentinel, as the browser does when it scrolls into view. */
  enter(userInput = true) {
    if (userInput) window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    for (const inst of io.instances) {
      if (inst.disconnected) continue;
      inst.cb(
        inst.els.map((target) => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry),
        {} as IntersectionObserver
      );
    }
  },
  get live() {
    return io.instances.filter((i) => !i.disconnected).length;
  },
};

export function installBrowserStandIns() {
  class FakeIO {
    entry: IOEntry;
    constructor(cb: IntersectionObserverCallback) {
      this.entry = { cb, els: [], disconnected: false };
      io.instances.push(this.entry);
    }
    observe(el: Element) {
      this.entry.els.push(el);
    }
    unobserve() {}
    disconnect() {
      this.entry.disconnected = true;
    }
    takeRecords() {
      return [];
    }
  }
  (globalThis as any).IntersectionObserver = FakeIO;
  window.matchMedia = ((q: string) => {
    const min = /min-width:\s*(\d+)/.exec(q);
    const max = /max-width:\s*(\d+)/.exec(q);
    const width = h.desktop ? 1280 : 390;
    const matches = min ? width >= Number(min[1]) : max ? width <= Number(max[1]) : q.includes("reduce") ? true : false;
    return {
      matches,
      media: q,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  window.scrollTo = (() => {}) as any;
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (window as any).IS_REACT_ACT_ENVIRONMENT = true;
}

export async function flush(times = 12) {
  for (let i = 0; i < times; i++) await act(async () => await Promise.resolve());
}

export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Captured ONCE, at module load. Anything that compares a row against a live window - `datePostedCutoff`, for one -
// calls Date.now() later, at render time, so a row placed exactly on a boundary (postedAt = NOW - 24h against a 24h
// window) is already a few milliseconds too old and gets dropped. Build fixtures a clear step inside a window, not on
// its edge; a cell that sits on the edge reads as a product bug when it is the fixture.
const NOW = Date.now();
/** Synthetic FIXTURE job. Every value is invented; company/domain/logo are fixture-only strings. */
export function fixtureJob(i: number, over: Partial<LiveJob> = {}): LiveJob {
  return {
    id: `fx-${i}`,
    title: `Fixture Analyst ${i}`,
    company: `Fixturecorp ${i}`,
    location: "Bengaluru, Karnataka, India",
    date: new Date(NOW - i * 3600_000).toISOString(),
    postedAt: new Date(NOW - i * 3600_000).toISOString(),
    salary: "₹12L - ₹18L",
    category: "engineering",
    remote: false,
    country: "IN",
    type: "full-time",
    directSource: true,
    applyUrl: `https://careers.fixture-${i}.invalid/apply`,
    companyDomain: `fixture-${i}.invalid`,
    description: "FIXTURE description.",
    skills: ["SQL"],
    ...over,
  };
}

export function page(jobs: LiveJob[], hasNextPage: boolean, totalCount = 100, nextCursor: string | null = null): GetJobsResult {
  return { jobs, totalCount, hasNextPage, nextCursor };
}

export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
