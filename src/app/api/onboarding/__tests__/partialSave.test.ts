import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "../route";

// Owner, 15 Dec, from a live abandoned signup: the person typed their roles, pressed Next, uploaded a resume and
// closed the tab. Step 2's upload was on record; the Step 1 answers were gone, and /onboarding sent them straight to
// the feed, so they could never supply them again. Step 1 now saves on Next with partial: true. These tests pin what
// that save may and may not do.

const mockDb = { user_preferences: new Map<string, any>() };

const defaultFromImplementation = (table: string) => {
  let filterVal: string | null = null;
  const queryObj: any = {
    eq: vi.fn((col: string, val: string) => {
      filterVal = val;
      return queryObj;
    }),
    is: vi.fn(() => queryObj),
    maybeSingle: vi.fn(async () => {
      if (table === "user_preferences") {
        return { data: (filterVal ? mockDb.user_preferences.get(filterVal) : null) || null, error: null };
      }
      return { data: null, error: null };
    }),
  };
  return {
    select: vi.fn(() => queryObj),
    upsert: vi.fn(async (payload: any) => {
      if (table === "user_preferences") {
        const existing = mockDb.user_preferences.get(payload.user_id) || {};
        mockDb.user_preferences.set(payload.user_id, { ...existing, ...payload });
      }
      return { data: payload, error: null };
    }),
  };
};

const mockSupabaseAdmin = {
  auth: {
    getUser: vi.fn(async (token: string) => {
      if (token === "new-user-token") {
        return { data: { user: { id: "user-new-789", email: "new@example.com" } }, error: null };
      }
      if (token === "existing-user-token") {
        return { data: { user: { id: "user-old-456", email: "old@example.com" } }, error: null };
      }
      return { data: { user: null }, error: new Error("Invalid session") };
    }),
  },
  from: vi.fn(defaultFromImplementation),
};

const markCompleted = vi.fn(async () => {});

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: vi.fn(() => mockSupabaseAdmin),
}));

vi.mock("@/lib/auth/onboarding", () => ({
  markAccountOnboardingCompleted: (...args: any[]) => markCompleted(...(args as [])),
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: vi.fn(() => undefined),
}));

const makeReq = (body: any, token: string) =>
  new Request("http://localhost/api/onboarding", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

const STEP_ONE = {
  roles: ["Backend Engineer"],
  employmentTypes: ["full-time"],
  country: "India",
  workAuth: "Authorized to work (No sponsorship required)",
  openToRemote: true,
  partial: true,
};

describe("Step 1 saves when Next is pressed, without claiming onboarding is finished", () => {
  beforeEach(() => {
    mockDb.user_preferences.clear();
    markCompleted.mockClear();
  });

  it("keeps the roles a new account typed, and does not mark onboarding complete", async () => {
    const res = await POST(makeReq(STEP_ONE, "new-user-token"));
    expect(res.status).toBe(200);

    const saved = mockDb.user_preferences.get("user-new-789");
    expect(saved).toBeTruthy();
    expect(saved.roles).toEqual(["Backend Engineer"]);
    expect(saved.employment_types).toEqual(["full-time"]);
    expect(saved.onboarding_completed).toBe(false);
    // The gate must stay closed: nothing may declare the account finished from a Step 1 save.
    expect(markCompleted).not.toHaveBeenCalled();
  });

  it("never downgrades an account that already finished onboarding", async () => {
    mockDb.user_preferences.set("user-old-456", {
      user_id: "user-old-456",
      roles: ["Backend Engineer"],
      onboarding_completed: true,
    });

    const res = await POST(makeReq({ ...STEP_ONE, roles: ["Frontend Engineer"] }, "existing-user-token"));
    expect(res.status).toBe(200);

    const saved = mockDb.user_preferences.get("user-old-456");
    expect(saved.roles).toEqual(["Frontend Engineer"]);
    expect(saved.onboarding_completed).toBe(true);
  });
});
