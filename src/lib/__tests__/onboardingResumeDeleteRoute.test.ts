/**
 * DELETE /api/onboarding/resume: the reader pressed "Delete resume", so the stored document, the pointer row and the
 * parsed facts all go. Every failure is returned; nothing half-deletes and answers 200.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ admin: null as any }));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: vi.fn(() => state.admin),
  getClientIpFromRequest: (req: Request) => req.headers.get("cf-connecting-ip") || "anonymous-client",
  executeAiCore: vi.fn(),
}));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: vi.fn(() => undefined),
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: vi.fn(async () => ({ allowed: true, retryAfter: 0, source: "shared" })),
}));

import { DELETE } from "@/app/api/onboarding/resume/route";

const USER_ID = "11111111-2222-3333-4444-555555555555";
const PATH = `${USER_ID}/onboarding/resume.pdf`;

type Fail = { table?: "onboarding_resume_uploads" | "onboarding_resume_profiles"; op?: "remove" };

function makeAdmin(opts: { fail?: Fail; pointer?: boolean } = {}) {
  const tables: Record<string, Map<string, any>> = {
    onboarding_resume_uploads: new Map(),
    onboarding_resume_profiles: new Map(),
    // The second door the ranking read opens (30 Dec 2026): the delete clears it too, or the feed keeps personalising
    // from a resume the reader removed.
    candidate_profiles: new Map(),
    // Where the dismissal is recorded, so the gate serves the feed unpersonalised instead of sending a completed
    // account back to onboarding.
    user_preferences: new Map(),
  };
  /** A table the fake does not know is a failure, not an undefined that quietly deletes nothing. */
  const tableFor = (table: string) => {
    const t = tables[table];
    if (!t) throw new Error(`fake supabase has no table "${table}"`);
    return t;
  };
  if (opts.pointer !== false) {
    tables.onboarding_resume_uploads.set(USER_ID, { user_id: USER_ID, storage_path: PATH });
  }
  tables.onboarding_resume_profiles.set(USER_ID, { user_id: USER_ID, source_storage_path: PATH, parse_status: "parsed" });
  const removed: string[] = [];
  const admin = {
    tables,
    removed,
    auth: {
      getUser: vi.fn(async (t: string) =>
        t === "good" ? { data: { user: { id: USER_ID } }, error: null } : { data: { user: null }, error: { message: "bad" } }
      ),
    },
    from: vi.fn((table: string) => {
      const rows = tableFor(table);
      return {
        select: () => ({
          eq: (_c: string, id: string) => ({
            maybeSingle: async () => ({ data: rows.get(id) ?? null, error: null }),
          }),
        }),
        delete: () => ({
          eq: async (_c: string, id: string) => {
            if (opts.fail?.table === table) return { error: { message: `${table} delete denied` } };
            const had = rows.delete(id);
            return { error: null, count: had ? 1 : 0 };
          },
        }),
        // The dismissal write. Recorded so a cell can assert it happened rather than trusting the call.
        update: (patch: any) => ({
          eq: async (_c: string, id: string) => {
            if (opts.fail?.table === table) return { error: { message: `${table} update denied` } };
            const existing = rows.get(id) ?? { user_id: id };
            rows.set(id, { ...existing, ...patch });
            return { error: null };
          },
        }),
      };
    }),
    storage: {
      from: () => ({
        remove: vi.fn(async (paths: string[]) => {
          if (opts.fail?.op === "remove") return { error: { message: "storage remove denied" } };
          removed.push(...paths);
          return { error: null };
        }),
      }),
    },
  };
  return admin;
}

function del(token = "good") {
  return new Request("https://app.test/api/onboarding/resume", {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
}

beforeEach(() => {
  state.admin = makeAdmin();
});

describe("DELETE /api/onboarding/resume", () => {
  it("removes the document and both rows, and reports what it removed", async () => {
    const res = await DELETE(del());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, document: true });
    expect(state.admin.removed).toEqual([PATH]);
    expect(state.admin.tables.onboarding_resume_uploads.size).toBe(0);
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(0);
  });

  it("deletes the parsed facts even when there is no stored document", async () => {
    state.admin = makeAdmin({ pointer: false });
    const res = await DELETE(del());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, document: false });
    expect(state.admin.removed).toEqual([]);
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(0);
  });

  it("returns the failure and keeps the rows when the document cannot be removed", async () => {
    state.admin = makeAdmin({ fail: { op: "remove" } });
    const res = await DELETE(del());
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("RESUME_DOCUMENT_DELETE_FAILED");
    expect(state.admin.tables.onboarding_resume_uploads.size).toBe(1);
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(1);
  });

  it("returns the failure when the parsed facts cannot be deleted", async () => {
    state.admin = makeAdmin({ fail: { table: "onboarding_resume_profiles" } });
    const res = await DELETE(del());
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("RESUME_PARSE_DELETE_FAILED");
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(1);
  });

  it("refuses without a valid session and deletes nothing", async () => {
    const res = await DELETE(del("bad"));
    expect(res.status).toBe(401);
    expect(state.admin.removed).toEqual([]);
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(1);
  });
});
