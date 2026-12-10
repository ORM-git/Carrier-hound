import { describe, expect, it } from "vitest";
import { checkAccountOnboardingCompleted } from "@/lib/auth/onboarding";
import { createFakeSupabase, seedCompletedAccount } from "./fakeSupabase";

const tombstoneReads = (db: ReturnType<typeof createFakeSupabase>) =>
  db.calls.filter((c) => c.includes("deleted_account_tombstones")).length;

describe("tombstone probe on a client that cannot read the table", () => {
  it("asks once per context after a 42501, then relies on server authority", async () => {
    const db = createFakeSupabase({
      failTables: { deleted_account_tombstones: { code: "42501", message: "permission denied for table" } },
    });
    seedCompletedAccount(db, "u-unprivileged");
    expect(await checkAccountOnboardingCompleted(db.client, "u-unprivileged")).toBe(true);
    const afterFirst = tombstoneReads(db);
    expect(afterFirst).toBe(1);
    expect(await checkAccountOnboardingCompleted(db.client, "u-unprivileged")).toBe(true);
    expect(tombstoneReads(db)).toBe(afterFirst);
  });

  it("a caller that knows it holds a user client never asks at all", async () => {
    const db = createFakeSupabase();
    seedCompletedAccount(db, "u-user-client");
    db.insert("deleted_account_tombstones", { user_id: "u-user-client" });
    expect(await checkAccountOnboardingCompleted(db.client, "u-user-client", { readTombstones: false })).toBe(true);
    expect(tombstoneReads(db)).toBe(0);
  });
});
