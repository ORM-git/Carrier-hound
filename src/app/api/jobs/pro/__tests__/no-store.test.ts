/**
 * Cache posture for the Pro feed, both the Next route and its serverless twin. The payload is unlocked for one
 * subscriber, so every response must be unstoreable and must vary on Authorization: a shared cache that keeps
 * one subscriber's unlock and hands it to the next caller is a leak. Test-only: pins the header contract on the
 * auth-failure paths and on a served (non-auth) response.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, fromMock, entitlementMock, banMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  fromMock: vi.fn(),
  entitlementMock: vi.fn(),
  banMock: vi.fn(),
}));

function chain() {
  const c: any = {};
  for (const m of ["select", "eq", "or", "in", "order", "limit", "range", "neq", "maybeSingle", "single"])
    c[m] = () => c;
  c.then = (resolve: any, reject: any) => Promise.resolve({ data: null, error: null, count: 0 }).then(resolve, reject);
  return c;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: getUserMock }, from: (...args: any[]) => { fromMock(...args); return chain(); } }),
}));
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: entitlementMock }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));

import { GET, POST } from "../route";
import { handler as netlifyJobsProHandler } from "../../../../../../netlify/functions/jobs-pro";

function expectNoStore(res: Response) {
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(res.headers.get("Vary") ?? "").toContain("Authorization");
}

describe("Pro feed cache posture", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    getUserMock.mockReset();
    fromMock.mockReset();
    entitlementMock.mockReset();
    banMock.mockReset();
    banMock.mockResolvedValue({ isBlocked: false });
    entitlementMock.mockResolvedValue({ isPro: true });
  });

  it("GET is no-store with Vary: Authorization when the caller is not signed in", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: new Error("no session") });
    const res = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1"));
    expect(res.status).toBe(401);
    expectNoStore(res);
  });

  it("POST is no-store with Vary: Authorization when the caller is not signed in", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: new Error("no session") });
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/pro", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: ["job-1"] }),
      })
    );
    expect(res.status).toBe(401);
    expectNoStore(res);
  });

  it("POST is no-store on a served-path error too, not only on auth failure", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "u1", user_metadata: {} } }, error: null });
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/pro", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer signed-in-token" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(400);
    expectNoStore(res);
  });
});

describe("Serverless Pro feed cache posture (netlify/functions/jobs-pro.ts)", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    getUserMock.mockReset();
    fromMock.mockReset();
    entitlementMock.mockReset();
    banMock.mockReset();
    banMock.mockResolvedValue({ isBlocked: false });
    entitlementMock.mockResolvedValue({ isPro: true });
  });

  it("is no-store with Vary: Authorization when the caller is not signed in", async () => {
    const res: any = await netlifyJobsProHandler({
      httpMethod: "GET",
      headers: {},
      queryStringParameters: { id: "job-1" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.headers.Vary).toContain("Authorization");
    expect(res.headers.Vary).toContain("Origin"); // CORS still varies on Origin
  });

  it("is no-store on a served path too, not only on auth failure", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "u1", user_metadata: {} } }, error: null });
    const res: any = await netlifyJobsProHandler({
      httpMethod: "GET",
      headers: { authorization: "Bearer signed-in-token" },
      queryStringParameters: { id: "job-1" },
    });
    // No subscription row in the fixture: the twin refuses with 403 after verifying the session.
    expect(res.statusCode).toBe(403);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(res.headers.Vary).toContain("Authorization");
  });
});
