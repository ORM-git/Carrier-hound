import { describe, expect, it } from "vitest";
import { upsertCandidateProfileRow } from "@/lib/resume/serverProfileWrite";

/**
 * These assert the helper, not the caller. Against the previous helper (client, row) the first case fails:
 * the row's own user_id reached the write, because the owner was set by route.ts before the call.
 */
function fakeClient() {
  const writes: Array<{ table: string; payload: Record<string, unknown> }> = [];
  const client = {
    from: (table: string) => ({
      upsert: async (payload: Record<string, unknown>) => {
        writes.push({ table, payload });
        return { error: null };
      },
    }),
  } as any;
  return { client, writes };
}

const OWNER = "079b959c-b049-4a50-bd5d-8451e1c94621";
const ATTACKER = "11111111-2222-3333-4444-555555555555";

describe("upsertCandidateProfileRow owns the owner column", () => {
  it("a user_id supplied in the row never reaches the write", async () => {
    const { client, writes } = fakeClient();
    await upsertCandidateProfileRow(client, OWNER, { user_id: ATTACKER, name: "A", confirmed_at: "2026-12-12T00:00:00Z" });

    expect(writes).toHaveLength(1);
    expect(writes[0].table).toBe("candidate_profiles");
    expect(writes[0].payload.user_id).toBe(OWNER);
    expect(writes[0].payload.name).toBe("A");
  });

  it("the verified owner is applied even when the row has no user_id at all", async () => {
    const { client, writes } = fakeClient();
    await upsertCandidateProfileRow(client, OWNER, { name: "A" });
    expect(writes[0].payload.user_id).toBe(OWNER);
  });

  it("refuses to write without a verified owner", async () => {
    const { client, writes } = fakeClient();
    await expect(upsertCandidateProfileRow(client, "", { user_id: ATTACKER, name: "A" })).rejects.toThrow(/verified owner/);
    expect(writes).toHaveLength(0);
  });

  it("does not mutate the caller's row", async () => {
    const { client } = fakeClient();
    const row = { user_id: ATTACKER, name: "A" };
    await upsertCandidateProfileRow(client, OWNER, row);
    expect(row.user_id).toBe(ATTACKER);
  });
});
