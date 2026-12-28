import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { handleAccountDeleteRequest } from "@/lib/account/deleteHandler";
import { createFakeSupabase, seedCompletedAccount } from "@/lib/auth/__tests__/fakeSupabase";
import { createHandler as createNetlifyDeleteHandler } from "../../../../netlify/functions/account-delete";

/**
 * A cached "setup is done" answer must not outlive the state it describes (main, 28 Dec 2026).
 *
 * The gate's cookie is written only on a verified completed-and-resume-present read and then skips the onboarding gate
 * for 24 hours. Both paths here change that state: a deleted identity, and an interrupted deletion cancelled back to a
 * fresh setup. Without the clear, the server reads the account as incomplete while the browser still says done - which
 * is exactly how the same account reached /pricing undiverted in one browser and was sent to /onboarding in another.
 */
async function cancelDeletion(db: ReturnType<typeof createFakeSupabase>, userId: string) {
  const req = new Request("http://localhost/api/account/delete", {
    method: "POST",
    headers: { authorization: `Bearer ${userId}`, "content-type": "application/json" },
    body: JSON.stringify({ action: "cancel" }),
  });
  return handleAccountDeleteRequest(req, { getSupabaseAdmin: () => db.client });
}

const clearedCookie = (res: Response) =>
  (res.headers.get("set-cookie") || "").split(/,(?=\s*[A-Za-z0-9_-]+=)/).filter((c) => c.trim().startsWith("cm_onb_done="));

describe("a path that resets onboarding clears the gate's cached answer", () => {
  beforeEach(() => {
    (globalThis as any).__mockSentry = { captureMessage: () => {} };
  });

  it("cancelling an interrupted deletion clears it", async () => {
    const db = createFakeSupabase();
    const user = db.signUp("reset@example.test");
    seedCompletedAccount(db, user.id);
    // The tombstone that makes the account read as "incomplete" again.
    db.insert("deleted_account_tombstones", { user_id: user.id, requested_at: new Date().toISOString() });

    const res = await cancelDeletion(db, user.id);
    expect(res.status).toBe(200);
    const cookies = clearedCookie(res);
    expect(cookies.length, "the reset left the gate's cached 'done' in the browser").toBeGreaterThan(0);
    expect(cookies[0]).toMatch(/Max-Age=0|max-age=0/i);
  });

  it("deleting the account clears it, so a fresh signup does not inherit it", async () => {
    const db = createFakeSupabase();
    const user = db.signUp("gone@example.test");
    seedCompletedAccount(db, user.id);

    const req = new Request("http://localhost/api/account/delete", {
      method: "POST",
      headers: { authorization: `Bearer ${user.id}`, "content-type": "application/json" },
    });
    const res = await handleAccountDeleteRequest(req, { getSupabaseAdmin: () => db.client });
    expect(res.status).toBe(200);
    const cookies = clearedCookie(res);
    expect(cookies.length, "the deleted identity's cached 'done' survived").toBeGreaterThan(0);
  });

  it("Netlify clears cm_onb_done after successful account deletion", async () => {
    const db = createFakeSupabase();
    const user = db.signUp("netlify@example.test");
    seedCompletedAccount(db, user.id);
    const handler = createNetlifyDeleteHandler({ getSupabaseAdmin: () => db.client });

    const res = await handler({
      httpMethod: "POST",
      headers: { authorization: `Bearer ${user.id}`, cookie: "cm_onb_done=1" },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
    expect(db.hasUser(user.id)).toBe(false);

    const cookie = new Headers(res.headers).get("set-cookie") ?? "";
    expect(cookie, "Netlify left cm_onb_done in the browser after deletion").toMatch(/^cm_onb_done=;/);
    expect(cookie.split(/;\s*/)).toEqual(expect.arrayContaining([
      "Max-Age=0", "Path=/", "HttpOnly", "SameSite=Lax", "Secure",
    ]));
  });

  it("clears the same cookie name the gate reads", () => {
    // The name is a literal here rather than an import, because importing the edge middleware into a lib module drags
    // the whole middleware graph in. This is what keeps the two in step: a rename in one file fails here.
    const middleware = readFileSync(resolve(__dirname, "../../../middleware.ts"), "utf8");
    const handler = readFileSync(resolve(__dirname, "../deleteHandler.ts"), "utf8");
    const fromMiddleware = middleware.match(/ONBOARDING_DONE_COOKIE = "([^"]+)"/)?.[1];
    const fromHandler = handler.match(/ONBOARDING_DONE_COOKIE = "([^"]+)"/)?.[1];
    expect(fromMiddleware).toBe("cm_onb_done");
    expect(fromHandler).toBe(fromMiddleware);
  });
});
