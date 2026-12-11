import { afterEach, describe, expect, it } from "vitest";
import { GET, HEAD } from "../route";

const ORIGINAL = { commit: process.env.NEXT_PUBLIC_CM_COMMIT, builtAt: process.env.NEXT_PUBLIC_CM_BUILT_AT };

afterEach(() => {
  if (ORIGINAL.commit === undefined) delete process.env.NEXT_PUBLIC_CM_COMMIT;
  else process.env.NEXT_PUBLIC_CM_COMMIT = ORIGINAL.commit;
  if (ORIGINAL.builtAt === undefined) delete process.env.NEXT_PUBLIC_CM_BUILT_AT;
  else process.env.NEXT_PUBLIC_CM_BUILT_AT = ORIGINAL.builtAt;
});

describe("/api/version", () => {
  it("reports the commit and build time the build inlined", async () => {
    process.env.NEXT_PUBLIC_CM_COMMIT = "3341f7e8182cb9bc5cca509f58cc35c89d68c6ef";
    process.env.NEXT_PUBLIC_CM_BUILT_AT = "2026-12-11T07:55:00.000Z";
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    await expect(res.json()).resolves.toEqual({
      commit: "3341f7e8182cb9bc5cca509f58cc35c89d68c6ef",
      builtAt: "2026-12-11T07:55:00.000Z",
    });
  });

  it("degrades to null instead of throwing when the build carried no identity", async () => {
    delete process.env.NEXT_PUBLIC_CM_COMMIT;
    delete process.env.NEXT_PUBLIC_CM_BUILT_AT;
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ commit: null, builtAt: null });
  });

  it("answers HEAD without a body", async () => {
    const res = await HEAD();
    expect(res.status).toBe(200);
  });
});
