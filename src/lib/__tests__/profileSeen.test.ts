import { describe, expect, it } from "vitest";
import { markProfileSeen } from "../jobs/profileSeen";

/**
 * The feed's last-seen write: one row, keyed by user_id, and never a reason for a request to fail.
 */
function fakeClient(result: { error?: any } | "throw") {
  const calls: Array<{ table: string; payload: any; column?: string; value?: string }> = [];
  const supabase = {
    from(table: string) {
      const entry: any = { table };
      calls.push(entry);
      const chain: any = {
        update: (payload: any) => {
          entry.payload = payload;
          return chain;
        },
        eq: async (column: string, value: string) => {
          entry.column = column;
          entry.value = value;
          if (result === "throw") throw new Error("network down");
          return { error: result.error ?? null };
        },
      };
      return chain;
    },
  };
  return { supabase, calls };
}

describe("markProfileSeen", () => {
  it("writes one timestamp against the reader's profile row", async () => {
    const { supabase, calls } = fakeClient({});
    const ok = await markProfileSeen(supabase, "user-1", Date.UTC(2026, 11, 29, 4, 0, 0));
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ table: "profiles", column: "user_id", value: "user-1" });
    expect(calls[0].payload.last_seen_at).toBe("2026-12-29T04:00:00.000Z");
  });

  it("reports a refused write without throwing", async () => {
    const { supabase } = fakeClient({ error: { message: "permission denied" } });
    await expect(markProfileSeen(supabase, "user-1")).resolves.toBe(false);
  });

  it("reports a throwing client without throwing", async () => {
    const { supabase } = fakeClient("throw");
    await expect(markProfileSeen(supabase, "user-1")).resolves.toBe(false);
  });

  it("does nothing at all without a client or a user", async () => {
    const { supabase, calls } = fakeClient({});
    await expect(markProfileSeen(null, "user-1")).resolves.toBe(false);
    await expect(markProfileSeen(supabase, null)).resolves.toBe(false);
    expect(calls).toHaveLength(0);
  });
});
