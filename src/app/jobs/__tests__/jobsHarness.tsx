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

export type Transport = (opts: any) => Promise<GetJobsResult>;

export const h = {
  user: null as null | { id: string; email: string },
  /** Rows the fake `saved_searches` table holds. A test seeds it (or reads it) to prove what was stored. */
  savedSearchRows: [] as any[],
  isPro: false,
  /** Whether the billing read is definitive. false models the unknown state (owner P0 9 Dec). */
  proDefinitive: true,
  apps: [] as any[],
  prefs: null as any,
  transport: (async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null })) as Transport,
  byId: (async () => null) as (id: string, isPro: boolean) => Promise<LiveJob | null>,
  /** When true, a null from byId reads as "masked" (withheld) instead of "missing". */
  byIdMasked: false,
  calls: [] as any[],
  /** The resume profile read. Default resolves null; a test can make it hang to prove the gate does not wait. */
  candidateProfile: (async () => null) as () => Promise<any>,
  desktop: false,
  router: { replace: vi.fn(), push: vi.fn(), back: vi.fn(), prefetch: vi.fn() },
};

export function resetHarness() {
  h.user = null;
  h.isPro = false;
  h.proDefinitive = true;
  h.apps = [];
  h.prefs = null;
  h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null });
  h.byId = async () => null;
  h.byIdMasked = false;
  h.calls = [];
  h.candidateProfile = async () => null;
  h.savedSearchRows = [];
  h.desktop = false;
  h.router.replace.mockReset();
  h.router.push.mockReset();
  io.instances.length = 0;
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
  return { ...actual, getAuthUser: async () => h.user, getUserPreferences: async () => (await h.prefs) ?? null };
};
export const billingMock = () => ({
  getProAccessStatus: async () => ({ isPro: h.isPro, isDefinitive: h.proDefinitive }),
});
export const trackerMock = async () => {
  const actual = await vi.importActual<typeof import("@/lib/tracker/storage")>("@/lib/tracker/storage");
  return {
    ...actual,
    getTrackedApplications: async () => h.apps,
    addApplicationToTracker: vi.fn(async () => {
      throw new Error("FIXTURE: tracker writes are not allowed in tests");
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
  usePathname: () => "/jobs",
  useSearchParams: () => new URLSearchParams(window.location.search),
});
export const funnelMock = () => ({ trackFunnelEvent: vi.fn() });
export const supabaseClientMock = () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: (table: string) => {
      // Saved searches (13 Dec) are the one table the jobs page reads and writes; everything else stays
      // closed, so no test can start depending on a database it did not declare.
      if (table === "saved_searches") return savedSearchesTable();
      throw new Error("FIXTURE: no database access from the jobs page tests");
    },
  }),
});

/**
 * Minimal PostgREST stand-in for `saved_searches`: select/eq/order, insert(...).select().single(), and
 * delete().eq(). Rows are plain objects held in `h.savedSearchRows`, so a test can assert exactly what the
 * page stored, not a summary of it.
 */
function savedSearchesTable() {
  const predicates: Array<(row: any) => boolean> = [];
  let mode: "select" | "insert" | "delete" = "select";
  let inserted: any = null;
  let orderBy: { key: string; ascending: boolean } | null = null;
  const matches = () => h.savedSearchRows.filter((row) => predicates.every((predicate) => predicate(row)));
  const result = () => {
    if (mode === "delete") {
      const doomed = new Set(matches().map((row) => row.id));
      h.savedSearchRows = h.savedSearchRows.filter((row) => !doomed.has(row.id));
      return { data: null, error: null };
    }
    let rows = matches().map((row) => ({ ...row }));
    if (orderBy) {
      const { key, ascending } = orderBy;
      rows = rows.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (ascending ? 1 : -1));
    }
    return { data: rows, error: null };
  };
  const api: any = {
    select: () => api,
    eq: (column: string, value: unknown) => {
      predicates.push((row) => row[column] === value);
      return api;
    },
    order: (key: string, options?: { ascending?: boolean }) => {
      orderBy = { key, ascending: options?.ascending !== false };
      return api;
    },
    insert: (row: any) => {
      mode = "insert";
      const duplicate = h.savedSearchRows.some(
        (existing) =>
          existing.user_id === row.user_id &&
          String(existing.name).trim().toLowerCase() === String(row.name).trim().toLowerCase()
      );
      if (duplicate) {
        inserted = { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      } else {
        inserted = {
          row: {
            id: `saved-${h.savedSearchRows.length + 1}`,
            created_at: new Date(Date.now() + h.savedSearchRows.length).toISOString(),
            ...row,
          },
          error: null,
        };
        h.savedSearchRows = [...h.savedSearchRows, inserted.row];
      }
      return api;
    },
    delete: () => {
      mode = "delete";
      return api;
    },
    single: async () => {
      if (mode === "insert") return inserted.error ? { data: null, error: inserted.error } : { data: { ...inserted.row }, error: null };
      const { data } = result();
      return { data: data && data[0] ? data[0] : null, error: null };
    },
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject),
  };
  return api;
}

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

export function page(jobs: LiveJob[], hasNextPage: boolean, totalCount = 100): GetJobsResult {
  return { jobs, totalCount, hasNextPage, nextCursor: null };
}

export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
