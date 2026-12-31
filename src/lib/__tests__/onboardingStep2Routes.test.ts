import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  admin: null as any,
  cfEnv: undefined as Record<string, unknown> | undefined,
  adminFactoryError: null as Error | null,
}));

vi.mock("@/lib/ai/serviceHandler", () => ({
  // The upload route's rate-limit seam reads these three from the same module (src/lib/onboarding/uploadRateLimit.ts,
  // 28 Dec 2026): `getRuntimeEnv` for the timeout override, the constant for its default, and `checkRateLimit` for the
  // local counter it falls back to. A mock that names none of them leaves the seam calling an undefined function and
  // reading an undefined timeout, so the route answers 500 on every path.
  getRuntimeEnv: (name: string, env?: Record<string, any>) => (env && env[name]) ?? process.env[name],
  AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT: 2000,
  checkRateLimit: () => ({ allowed: true, retryAfter: 0, currentCount: 1 }),
  getSupabaseAdminClient: vi.fn((..._args: unknown[]) => {
    if (state.adminFactoryError) throw state.adminFactoryError;
    return state.admin;
  }),
  getClientIpFromRequest: (req: Request) => req.headers.get("cf-connecting-ip") || "anonymous-client",
}));
const plan = vi.hoisted(() => ({ answer: { isPro: true } as { isPro: boolean } | null, reads: 0 }));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlementOrNull: async () => { plan.reads += 1; return plan.answer; },
}));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: vi.fn(() => (state.cfEnv ? { env: state.cfEnv, ctx: {} } : undefined)),
}));

import { POST as postLinkedIn, GET as getLinkedIn } from "@/app/api/onboarding/linkedin/route";
import { POST as postResume } from "@/app/api/onboarding/resume/route";
import { RESUME_MIME } from "@/lib/onboarding/step2Resume";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";

const FLAG = "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED";

const NO_STORE = "private, no-cache, no-store, must-revalidate";
const USER_ID = "11111111-2222-3333-4444-555555555555";
const enc = (s: string) => new TextEncoder().encode(s);
const PDF = enc("%PDF-1.7\n%%EOF");

function makeAdmin(opts: {
  updateUserError?: any;
  readError?: any;
  previousPath?: string | null;
  uploadError?: any;
  upsertError?: any;
  orphans?: string[];
  throwOn?: "getUser" | "updateUser" | "read" | "upload" | "upsert" | "removeOld" | "rpc";
  /** The upsert commits the row remotely, then the call throws (e.g. connection reset after commit). */
  upsertCommitsThenThrows?: boolean;
  /** The pointer re-read after a failed upsert is unavailable: "error" returns an error, "throw" throws. */
  rereadFails?: "error" | "throw";
  /** What the auth record holds for user_metadata.linkedin_url, for the read side. */
  linkedinUrl?: string | null;
} = {}) {
  const calls = {
    updateUserById: [] as any[],
    uploads: [] as { path: string; contentType: string; upsert: boolean }[],
    upserts: [] as any[],
    removes: [] as string[][],
    rpc: [] as any[],
  };
  const boom = (where: string) => {
    if (opts.throwOn === where) throw new Error(`network reset during ${where}`);
  };
  // Server-side pointer row; reads after the first one are re-reads.
  let pointerRow: { storage_path: string } | null = opts.previousPath ? { storage_path: opts.previousPath } : null;
  let reads = 0;
  const admin = {
    calls,
    auth: {
      getUser: vi.fn(async (t: string) => {
        boom("getUser");
        return t === "good"
          ? { data: { user: { id: USER_ID, user_metadata: opts.linkedinUrl ? { linkedin_url: opts.linkedinUrl } : {} } }, error: null }
          : { data: { user: null }, error: { message: "bad" } };
      }),
      admin: {
        updateUserById: vi.fn(async (id: string, attrs: any) => {
          boom("updateUser");
          calls.updateUserById.push({ id, attrs });
          return { data: {}, error: opts.updateUserError ?? null };
        }),
      },
    },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            reads++;
            if (reads === 1) {
              boom("read");
              return { data: pointerRow, error: opts.readError ?? null };
            }
            if (opts.rereadFails === "throw") throw new Error("network reset during reread");
            if (opts.rereadFails === "error") return { data: null, error: { message: "upstream timeout" } };
            return { data: pointerRow, error: null };
          },
        }),
      }),
      upsert: async (row: any) => {
        calls.upserts.push(row);
        if (opts.upsertCommitsThenThrows) {
          pointerRow = { storage_path: row.storage_path };
          throw new Error("connection reset after commit");
        }
        boom("upsert");
        if (!opts.upsertError) pointerRow = { storage_path: row.storage_path };
        return { error: opts.upsertError ?? null };
      },
    })),
    storage: {
      from: vi.fn(() => ({
        upload: async (path: string, _blob: Blob, o: any) => {
          calls.uploads.push({ path, contentType: o.contentType, upsert: o.upsert });
          boom("upload");
          return { error: opts.uploadError ?? null };
        },
        remove: async (names: string[]) => {
          calls.removes.push(names);
          if (opts.previousPath && names[0] === opts.previousPath) boom("removeOld");
          return { error: null };
        },
      })),
    },
    rpc: vi.fn(async (name: string, args: any) => {
      calls.rpc.push({ name, args });
      boom("rpc");
      return { data: (opts.orphans ?? []).map((object_name) => ({ object_name })), error: null };
    }),
  };
  return admin;
}

let rateAllowed = true;
const rateKeys: string[] = [];
// Per-key control, so a cell can spend one counter without spending the other (#3680).
let rateBlockedKeys = new Set<string>();
let rateCounts = new Map<string, number>();

beforeEach(() => {
  process.env[FLAG] = "true";
  state.cfEnv = undefined;
  state.adminFactoryError = null;
  vi.mocked(getSupabaseAdminClient).mockClear();
  rateAllowed = true;
  rateKeys.length = 0;
  rateBlockedKeys = new Set<string>();
  rateCounts = new Map<string, number>();
  (globalThis as any).__mockRateLimitClient = {
    rpc: async (_n: string, args: any) => {
      rateKeys.push(args.p_key);
      const allowed = rateAllowed && !rateBlockedKeys.has(args.p_key);
      return {
        data: { allowed, retry_after: allowed ? 0 : 120, current_count: rateCounts.get(args.p_key) ?? 1 },
        error: null,
      };
    },
  };
});
afterEach(() => {
  delete (globalThis as any).__mockRateLimitClient;
  delete process.env[FLAG];
});

function linkedInReq(body: unknown, token = "good") {
  return new Request("http://localhost/api/onboarding/linkedin", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "cf-connecting-ip": "1.2.3.4" },
    body: JSON.stringify(body),
  });
}

function resumeReq(file: File | null, token = "good") {
  const form = new FormData();
  if (file) form.append("file", file);
  return new Request("http://localhost/api/onboarding/resume", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "1.2.3.4" },
    body: form,
  });
}

// Two surfaces save through this route (owner, 31 Dec 2026). /profile refuses a Free account; onboarding never does.
describe("POST /api/onboarding/linkedin, by surface and plan", () => {
  const url = "https://www.linkedin.com/in/jane-doe";
  const post = async (body: unknown, answer: { isPro: boolean } | null) => {
    state.admin = makeAdmin();
    plan.answer = answer;
    plan.reads = 0;
    const res = await postLinkedIn(linkedInReq(body));
    return { status: res.status, body: await res.json(), writes: state.admin.calls.updateUserById.length };
  };

  it("refuses a Free account's save from /profile with a 403 and writes nothing", async () => {
    const res = await post({ linkedinUrl: url, surface: "profile" }, { isPro: false });
    expect(res).toEqual({ status: 403, body: { error: "Pro plan required", code: "PRO_REQUIRED" }, writes: 0 });
  });

  it("lets a Free account save during onboarding, without reading the plan", async () => {
    const res = await post({ linkedinUrl: url }, { isPro: false });
    expect(res.status).toBe(200);
    expect(res.writes).toBe(1);
    expect(plan.reads).toBe(0);
  });

  it.each([["Pro", { isPro: true }], ["a plan that could not be read", null]])("saves from /profile for %s", async (_name, answer) => {
    const res = await post({ linkedinUrl: url, surface: "profile" }, answer);
    expect(res.status).toBe(200);
    expect(res.writes).toBe(1);
  });
});

describe("POST /api/onboarding/linkedin", () => {
  it("normalizes and saves to user_metadata only (no scraping), with no-store", async () => {
    state.admin = makeAdmin();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await postLinkedIn(linkedInReq({ linkedinUrl: "linkedin.com/in/jane-doe/" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await res.json()).toEqual({ ok: true, linkedinUrl: "https://www.linkedin.com/in/jane-doe" });
    expect(state.admin.calls.updateUserById).toEqual([
      { id: USER_ID, attrs: { user_metadata: { linkedin_url: "https://www.linkedin.com/in/jane-doe" } } },
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("rejects invalid URLs with 400 and writes nothing", async () => {
    state.admin = makeAdmin();
    const res = await postLinkedIn(linkedInReq({ linkedinUrl: "http://www.linkedin.com/in/jane" }));
    expect(res.status).toBe(400);
    expect(state.admin.calls.updateUserById).toHaveLength(0);
  });

  // A reader who wants the URL off their profile had no path to remove it: the validator refused an empty string with
  // "Please enter your LinkedIn profile URL.", so the field cleared, the save was refused, and the stored value stayed.
  it("clears a saved URL when the field is submitted empty or whitespace, writing null to the same key", async () => {
    state.admin = makeAdmin({ linkedinUrl: "https://www.linkedin.com/in/jane-doe" });
    for (const empty of ["", "   "]) {
      state.admin.calls.updateUserById.length = 0;
      const res = await postLinkedIn(linkedInReq({ linkedinUrl: empty }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, linkedinUrl: null });
      expect(state.admin.calls.updateUserById).toEqual([{ id: USER_ID, attrs: { user_metadata: { linkedin_url: null } } }]);
    }
  });

  it("does not treat a missing or non-string field as a clear", async () => {
    // Only an explicitly empty string is a clear. A body with no field, or a null, is a malformed request: it must
    // 400 and leave the saved URL exactly where it was, or a bug in any caller would silently wipe the reader's URL.
    state.admin = makeAdmin({ linkedinUrl: "https://www.linkedin.com/in/jane-doe" });
    for (const body of [{}, { linkedinUrl: null }] as unknown[]) {
      state.admin.calls.updateUserById.length = 0;
      const res = await postLinkedIn(linkedInReq(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Please enter your LinkedIn profile URL." });
      expect(state.admin.calls.updateUserById).toHaveLength(0);
    }
  });

  it("returns 500 and leaves the URL alone when clearing fails", async () => {
    state.admin = makeAdmin({ linkedinUrl: "https://www.linkedin.com/in/jane-doe", updateUserError: { message: "boom" } });
    const res = await postLinkedIn(linkedInReq({ linkedinUrl: "" }));
    expect(res.status).toBe(500);
  });

  it("returns 500 when the Supabase update fails", async () => {
    state.admin = makeAdmin({ updateUserError: { message: "boom" } });
    const res = await postLinkedIn(linkedInReq({ linkedinUrl: "https://www.linkedin.com/in/jane-doe" }));
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
  });

  it("401 without a valid token; 429 with Retry-After when rate limited (per user and per IP keys)", async () => {
    state.admin = makeAdmin();
    expect((await postLinkedIn(linkedInReq({}, "bad"))).status).toBe(401);
    rateAllowed = false;
    const res = await postLinkedIn(linkedInReq({ linkedinUrl: "https://www.linkedin.com/in/jane-doe" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(rateKeys).toEqual(expect.arrayContaining([`onboarding_linkedin:user:${USER_ID}`, "onboarding_linkedin:ip:1.2.3.4"]));
    expect(state.admin.calls.updateUserById).toHaveLength(0);
  });
});

describe("POST /api/onboarding/resume", () => {
  it("stores a PDF privately under <uid>/onboarding/, writes the pointer and retires the old file", async () => {
    state.admin = makeAdmin({ previousPath: `${USER_ID}/onboarding/old.pdf`, orphans: [`${USER_ID}/onboarding/stale.pdf`] });
    const res = await postResume(resumeReq(new File([PDF], "My CV.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, fileName: "My CV.pdf", kind: "pdf", sizeBytes: PDF.byteLength });

    const [upload] = state.admin.calls.uploads;
    expect(upload.path).toMatch(new RegExp(`^${USER_ID}/onboarding/[0-9a-f-]{36}\\.pdf$`));
    expect(upload).toMatchObject({ contentType: RESUME_MIME.pdf, upsert: false });
    expect(state.admin.calls.upserts[0]).toMatchObject({ user_id: USER_ID, storage_path: upload.path, mime_type: RESUME_MIME.pdf });
    expect(state.admin.calls.removes).toContainEqual([`${USER_ID}/onboarding/old.pdf`]);
    expect(state.admin.calls.removes).toContainEqual([`${USER_ID}/onboarding/stale.pdf`]);
    expect(rateKeys).toEqual(expect.arrayContaining([`onboarding_resume:user:${USER_ID}`, "onboarding_resume:ip:1.2.3.4"]));
  });

  it("admits an account's first upload when the IP ceiling is spent (#3680)", async () => {
    // The row: a fresh account on a shared egress address. Its own counter is at 1 - this request is its first - so
    // the IP ceiling must not refuse it; the IP's first-upload budget answers instead.
    state.admin = makeAdmin();
    rateBlockedKeys.add("onboarding_resume:ip:1.2.3.4");
    const res = await postResume(resumeReq(new File([PDF], "My CV.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(200);
    expect(rateKeys).toContain("onboarding_resume:ip-first:1.2.3.4");
  });

  it("still refuses an account that has already uploaded when the IP ceiling is spent", async () => {
    state.admin = makeAdmin();
    rateBlockedKeys.add("onboarding_resume:ip:1.2.3.4");
    rateCounts.set(`onboarding_resume:user:${USER_ID}`, 2);
    const res = await postResume(resumeReq(new File([PDF], "My CV.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(rateKeys).not.toContain("onboarding_resume:ip-first:1.2.3.4");
  });

  it("rejects a file whose magic bytes don't match (no upload)", async () => {
    state.admin = makeAdmin();
    const res = await postResume(resumeReq(new File([enc("not a pdf")], "cv.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(400);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("rejects disallowed MIME types and missing files", async () => {
    state.admin = makeAdmin();
    expect((await postResume(resumeReq(new File([PDF], "cv.txt", { type: "text/plain" })))).status).toBe(400);
    expect((await postResume(resumeReq(null))).status).toBe(400);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("returns 413 for a body over the cap, before upload", async () => {
    state.admin = makeAdmin();
    const big = new Uint8Array(5 * 1024 * 1024 + 70 * 1024);
    big.set(PDF);
    const res = await postResume(resumeReq(new File([big], "cv.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(413);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("returns 500 and uploads nothing when the pointer read fails", async () => {
    state.admin = makeAdmin({ readError: { message: "db down" } });
    const res = await postResume(resumeReq(new File([PDF], "cv.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(500);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("returns 500 when the storage upload fails and writes no pointer", async () => {
    state.admin = makeAdmin({ uploadError: { message: "storage down" } });
    const res = await postResume(resumeReq(new File([PDF], "cv.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(500);
    expect(state.admin.calls.upserts).toHaveLength(0);
  });

  it("removes the just-uploaded object when the pointer upsert fails (no orphan), keeps the old file", async () => {
    state.admin = makeAdmin({ upsertError: { message: "constraint" }, previousPath: `${USER_ID}/onboarding/old.pdf` });
    const res = await postResume(resumeReq(new File([PDF], "cv.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(500);
    const newPath = state.admin.calls.uploads[0].path;
    expect(state.admin.calls.removes).toEqual([[newPath]]);
  });

  it("401 without a valid token; 429 when rate limited, before reading the body", async () => {
    state.admin = makeAdmin();
    expect((await postResume(resumeReq(null, "bad"))).status).toBe(401);
    rateAllowed = false;
    const res = await postResume(resumeReq(new File([PDF], "cv.pdf", { type: RESUME_MIME.pdf })));
    expect(res.status).toBe(429);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });
});

const validPdf = () => new File([PDF], "cv.pdf", { type: RESUME_MIME.pdf });
const validLinkedIn = { linkedinUrl: "https://www.linkedin.com/in/jane-doe" };

describe("feature flag: false really disables both endpoints", () => {
  it.each([undefined, "false", "FALSE", "1", "yes", ""])("process.env flag %s => 503 before any work", async (value) => {
    if (value === undefined) delete process.env[FLAG];
    else process.env[FLAG] = value;
    state.admin = makeAdmin();
    for (const res of [await postLinkedIn(linkedInReq(validLinkedIn)), await postResume(resumeReq(validPdf()))]) {
      expect(res.status).toBe(503);
      expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
      expect((await res.json()).code).toBe("FEATURE_COMING_SOON");
    }
    expect(getSupabaseAdminClient).not.toHaveBeenCalled();
    expect(state.admin.calls.updateUserById).toHaveLength(0);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("Cloudflare env binding 'false' overrides a build-time process.env 'true'", async () => {
    process.env[FLAG] = "true";
    state.cfEnv = { [FLAG]: "false" };
    state.admin = makeAdmin();
    expect((await postLinkedIn(linkedInReq(validLinkedIn))).status).toBe(503);
    expect((await postResume(resumeReq(validPdf()))).status).toBe(503);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("Cloudflare env binding 'true' enables it even when process.env is unset", async () => {
    delete process.env[FLAG];
    state.cfEnv = { [FLAG]: "true", SUPABASE_SERVICE_ROLE_KEY: "svc" };
    state.admin = makeAdmin();
    expect((await postLinkedIn(linkedInReq(validLinkedIn))).status).toBe(200);
    expect((await postResume(resumeReq(validPdf()))).status).toBe(200);
    // The CF env object is what the admin client is built from.
    expect(vi.mocked(getSupabaseAdminClient).mock.calls[0][0]).toBe(state.cfEnv);
  });

  it("ignores client-style overrides: ?step2_enabled=true does not enable a disabled flag", async () => {
    process.env[FLAG] = "false";
    state.admin = makeAdmin();
    const req = new Request("http://localhost/api/onboarding/linkedin?step2_enabled=true", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer good" },
      body: JSON.stringify(validLinkedIn),
    });
    expect((await postLinkedIn(req)).status).toBe(503);
  });
});

describe("service role key handling", () => {
  it("missing service key => 503 on both routes, and no anon fallback is requested", async () => {
    state.adminFactoryError = new Error('{"missing":["SUPABASE_SERVICE_ROLE_KEY"]}');
    expect((await postLinkedIn(linkedInReq(validLinkedIn))).status).toBe(503);
    expect((await postResume(resumeReq(validPdf()))).status).toBe(503);
    for (const call of vi.mocked(getSupabaseAdminClient).mock.calls) {
      expect(call[1]).not.toBe(true); // allowAnonFallback must never be set
    }
  });
});

describe("thrown failures return a clean 500 and never leave an orphan blob", () => {
  it("LinkedIn: updateUserById throws => 500 no-store", async () => {
    state.admin = makeAdmin({ throwOn: "updateUser" });
    const res = await postLinkedIn(linkedInReq(validLinkedIn));
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(JSON.stringify(await res.json())).not.toMatch(/network reset/);
  });

  it("LinkedIn: getUser throws => 500", async () => {
    state.admin = makeAdmin({ throwOn: "getUser" });
    expect((await postLinkedIn(linkedInReq(validLinkedIn))).status).toBe(500);
  });

  it("resume: getUser throws => 500, nothing uploaded", async () => {
    state.admin = makeAdmin({ throwOn: "getUser" });
    const res = await postResume(resumeReq(validPdf()));
    expect(res.status).toBe(500);
    expect(state.admin.calls.uploads).toHaveLength(0);
    expect(state.admin.calls.removes).toHaveLength(0);
  });

  it("resume: pointer read throws => 500, nothing uploaded", async () => {
    state.admin = makeAdmin({ throwOn: "read" });
    expect((await postResume(resumeReq(validPdf()))).status).toBe(500);
    expect(state.admin.calls.uploads).toHaveLength(0);
  });

  it("resume: upload throws (may have partially written) => 500 and the blob path is removed", async () => {
    state.admin = makeAdmin({ throwOn: "upload" });
    const res = await postResume(resumeReq(validPdf()));
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
    const path = state.admin.calls.uploads[0].path;
    expect(state.admin.calls.removes).toEqual([[path]]);
    expect(state.admin.calls.upserts).toHaveLength(0);
  });

  it("resume: pointer upsert throws => 500 and the new blob is removed, old file kept", async () => {
    state.admin = makeAdmin({ throwOn: "upsert", previousPath: `${USER_ID}/onboarding/old.pdf` });
    const res = await postResume(resumeReq(validPdf()));
    expect(res.status).toBe(500);
    const path = state.admin.calls.uploads[0].path;
    expect(state.admin.calls.removes).toEqual([[path]]);
  });

  it("resume: upsert commits remotely then throws => re-read finds the new row, blob NOT deleted, save kept", async () => {
    const old = `${USER_ID}/onboarding/old.pdf`;
    state.admin = makeAdmin({ upsertCommitsThenThrows: true, previousPath: old });
    const res = await postResume(resumeReq(validPdf()));
    expect(res.status).toBe(200);
    const path = state.admin.calls.uploads[0].path;
    expect(state.admin.calls.removes.flat()).not.toContain(path);
    expect(state.admin.calls.removes).toContainEqual([old]);
  });

  it("resume: upsert throws and the pointer re-read is unavailable => 500, blob kept for the orphan sweep", async () => {
    for (const rereadFails of ["error", "throw"] as const) {
      state.admin = makeAdmin({ throwOn: "upsert", rereadFails, previousPath: `${USER_ID}/onboarding/old.pdf` });
      const res = await postResume(resumeReq(validPdf()));
      expect(res.status).toBe(500);
      expect(state.admin.calls.removes).toHaveLength(0);
    }
  });

  it("resume: storage upload returns an error => 500 and the (possibly partial) blob is removed", async () => {
    state.admin = makeAdmin({ uploadError: { message: "503 from storage" } });
    expect((await postResume(resumeReq(validPdf()))).status).toBe(500);
    expect(state.admin.calls.removes).toEqual([[state.admin.calls.uploads[0].path]]);
  });

  it("resume: post-commit failures (old-file removal / orphan sweep throw) keep the save: 200, new blob kept", async () => {
    for (const throwOn of ["removeOld", "rpc"] as const) {
      state.admin = makeAdmin({ throwOn, previousPath: `${USER_ID}/onboarding/old.pdf` });
      const res = await postResume(resumeReq(validPdf()));
      expect(res.status).toBe(200);
      const newPath = state.admin.calls.uploads[0].path;
      expect(state.admin.calls.removes.flat()).not.toContain(newPath);
    }
  });
});

function linkedInGet(token = "good") {
  return new Request("http://localhost/api/onboarding/linkedin", {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "1.2.3.4" },
  });
}

// Owner report, 12 Dec: the save succeeded, the toast said so, and after a reload the field was empty. POST writes
// user_metadata on the auth record; the page read the copy of that object the browser cached at sign-in. This route is
// the read side, so a reload asks the record instead of the cache.
describe("GET /api/onboarding/linkedin", () => {
  it("returns the stored URL, normalized, with no-store", async () => {
    state.admin = makeAdmin({ linkedinUrl: "https://www.linkedin.com/in/jane-doe/" });
    const res = await getLinkedIn(linkedInGet());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await res.json()).toEqual({ ok: true, linkedinUrl: "https://www.linkedin.com/in/jane-doe" });
    // A read never writes.
    expect(state.admin.calls.updateUserById).toHaveLength(0);
  });

  it("answers null when nothing is stored, so the field stays empty rather than showing a broken value", async () => {
    state.admin = makeAdmin();
    const res = await getLinkedIn(linkedInGet());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, linkedinUrl: null });
  });

  it("answers null for a stored value that is not a LinkedIn profile URL", async () => {
    state.admin = makeAdmin({ linkedinUrl: "https://evil.test/in/jane" });
    const res = await getLinkedIn(linkedInGet());
    expect(await res.json()).toEqual({ ok: true, linkedinUrl: null });
  });

  it("401 without a valid token", async () => {
    state.admin = makeAdmin({ linkedinUrl: "https://www.linkedin.com/in/jane-doe" });
    expect((await getLinkedIn(linkedInGet("bad"))).status).toBe(401);
    const bare = new Request("http://localhost/api/onboarding/linkedin", { method: "GET" });
    expect((await getLinkedIn(bare)).status).toBe(401);
  });

  it("503 while the feature flag is off", async () => {
    process.env[FLAG] = "false";
    state.admin = makeAdmin({ linkedinUrl: "https://www.linkedin.com/in/jane-doe" });
    expect((await getLinkedIn(linkedInGet())).status).toBe(503);
  });
});
