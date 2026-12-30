/**
 * DELETE /api/onboarding/resume: the reader pressed "Delete resume", so the stored document, the pointer row and the
 * parsed facts all go. Every failure is returned; nothing half-deletes and answers 200.
 *
 * The database is the shared in-memory stub (`src/lib/auth/__tests__/fakeSupabase.ts`), not a chain rolled here. This
 * route performs three deletes, one update and a storage removal; a hand-rolled fake that models the calls it was
 * written against answers `update is not a function` the moment the route learns a fourth, and the stub now records a
 * storage removal and can be told to fail it, so there is nothing left this file needs of its own.
 */
import { describe, it, expect, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as any }));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: vi.fn(() => state.db.client),
  getClientIpFromRequest: (req: Request) => req.headers.get("cf-connecting-ip") || "anonymous-client",
  executeAiCore: vi.fn(),
}));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: vi.fn(() => undefined),
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: vi.fn(async () => ({ allowed: true, retryAfter: 0, source: "shared" })),
}));

import { createFakeSupabase } from "@/lib/auth/__tests__/fakeSupabase";
import { DELETE } from "@/app/api/onboarding/resume/route";

type Fail = { table?: "onboarding_resume_uploads" | "onboarding_resume_profiles"; op?: "remove" };

function makeDb(opts: { fail?: Fail; pointer?: boolean } = {}) {
  const db = createFakeSupabase();
  const user = db.signUp("reader@example.com");
  const path = `${user.id}/onboarding/resume.pdf`;
  // The pointer row is what carries the document's path; without it the route still deletes the parsed facts.
  if (opts.pointer !== false) {
    db.insert("onboarding_resume_uploads", { user_id: user.id, storage_path: path });
  }
  db.insert("onboarding_resume_profiles", { user_id: user.id, source_storage_path: path, parse_status: "parsed" });
  // A table the stub does not know is not a failure here: it answers for any table, which is what the route needs when
  // it grows a fourth delete. What a cell injects is an ERROR on a named table, and that is still per-table.
  if (opts.fail?.op === "remove") db.setStorageRemoveError({ message: "storage remove denied" });
  if (opts.fail?.table) db.setFailTable(opts.fail.table, { message: `${opts.fail.table} delete denied` });
  return { db, userId: user.id, path };
}

function del(token: string) {
  return new Request("https://app.test/api/onboarding/resume", {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("DELETE /api/onboarding/resume", () => {
  it("removes the document and both rows, and reports what it removed", async () => {
    const { db, userId, path } = makeDb();
    state.db = db;
    const res = await DELETE(del(userId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, document: true });
    expect(db.removedPaths).toEqual([path]);
    expect(db.rowsOf("onboarding_resume_uploads")).toHaveLength(0);
    expect(db.rowsOf("onboarding_resume_profiles")).toHaveLength(0);
  });

  it("deletes the parsed facts even when there is no stored document", async () => {
    const { db, userId } = makeDb({ pointer: false });
    state.db = db;
    const res = await DELETE(del(userId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, document: false });
    expect(db.removedPaths).toEqual([]);
    expect(db.rowsOf("onboarding_resume_profiles")).toHaveLength(0);
  });

  it("returns the failure and keeps the rows when the document cannot be removed", async () => {
    const { db, userId } = makeDb({ fail: { op: "remove" } });
    state.db = db;
    const res = await DELETE(del(userId));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("RESUME_DOCUMENT_DELETE_FAILED");
    expect(db.rowsOf("onboarding_resume_uploads")).toHaveLength(1);
    expect(db.rowsOf("onboarding_resume_profiles")).toHaveLength(1);
  });

  it("returns the failure when the parsed facts cannot be deleted", async () => {
    const { db, userId } = makeDb({ fail: { table: "onboarding_resume_profiles" } });
    state.db = db;
    const res = await DELETE(del(userId));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("RESUME_PARSE_DELETE_FAILED");
    expect(db.rowsOf("onboarding_resume_profiles")).toHaveLength(1);
  });

  it("refuses without a valid session and deletes nothing", async () => {
    const { db } = makeDb();
    state.db = db;
    const res = await DELETE(del("not-a-session"));
    expect(res.status).toBe(401);
    expect(db.removedPaths).toEqual([]);
    expect(db.rowsOf("onboarding_resume_profiles")).toHaveLength(1);
  });

  it("records the dismissal so a completed account is not sent back to onboarding", async () => {
    // The fourth call this route makes, and the one the hand-rolled fakes kept missing: without it the gate's three
    // doors are empty and a paying reader who deleted a resume is locked out of the feed.
    const { db, userId } = makeDb();
    state.db = db;
    const res = await DELETE(del(userId));
    expect(res.status).toBe(200);
    expect(db.calls).toContain("update:user_preferences");
  });
});
