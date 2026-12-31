// 31 Dec 2026: the end of setup copies the parsed facts to the profile. The browser wrote them itself; the server does it now.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ user: { id: "u-1" } as any, writes: [] as any[], ids: [] as string[], writeError: null as any }));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => "203.0.113.9",
  getSupabaseAdminClient: () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: (_c: string, id: string) => { h.ids.push(id); return q; },
        maybeSingle: async () => ({
          data: table === "onboarding_resume_profiles"
            ? { parse_status: "parsed", parsed_at: "2026-12-31T04:00:00Z", profile: { name: "From The File", skills: ["Python"] } }
            : null,
          error: null,
        }),
        upsert: async (row: any) => { h.writes.push(row); return { error: h.writeError }; },
      };
      return q;
    },
  }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { PATCH } from "@/app/api/onboarding/resume/route";

const finish = (headers: Record<string, string> = { authorization: "Bearer tok" }) =>
  PATCH(new Request("http://localhost/api/onboarding/resume", {
    method: "PATCH", headers, body: JSON.stringify({ user_id: "someone-else", profile: { name: "By Hand" } }),
  }));

beforeEach(() => Object.assign(h, { user: { id: "u-1" }, writes: [], ids: [], writeError: null }));

describe("PATCH /api/onboarding/resume", () => {
  it("writes what the server read from the file, for the session's reader, and nothing from the request", async () => {
    expect((await finish()).status).toBe(200);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({ user_id: "u-1", name: "From The File", skills: ["Python"] });
    expect(new Set(h.ids)).toEqual(new Set(["u-1"]));
  });
  it("refuses a request with no session, and one whose session is not valid", async () => {
    expect((await finish({})).status).toBe(401);
    h.user = null;
    expect((await finish()).status).toBe(401);
    expect(h.writes).toEqual([]);
  });
  it("says so when the write fails", async () => {
    h.writeError = { code: "42501" };
    expect((await finish()).status).toBe(500);
  });
});
