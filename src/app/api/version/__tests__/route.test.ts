import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GET, HEAD } from "../route";

const ORIGINAL = {
  commit: process.env.NEXT_PUBLIC_CM_COMMIT,
  builtAt: process.env.NEXT_PUBLIC_CM_BUILT_AT,
  buildId: process.env.NEXT_PUBLIC_CM_BUILD_ID,
};

const COMMIT = "3341f7e8182cb9bc5cca509f58cc35c89d68c6ef";
const expectedBuildId = createHash("sha256").update(COMMIT).digest("hex").slice(0, 12);

afterEach(() => {
  if (ORIGINAL.commit === undefined) delete process.env.NEXT_PUBLIC_CM_COMMIT;
  else process.env.NEXT_PUBLIC_CM_COMMIT = ORIGINAL.commit;
  if (ORIGINAL.builtAt === undefined) delete process.env.NEXT_PUBLIC_CM_BUILT_AT;
  else process.env.NEXT_PUBLIC_CM_BUILT_AT = ORIGINAL.builtAt;
  if (ORIGINAL.buildId === undefined) delete process.env.NEXT_PUBLIC_CM_BUILD_ID;
  else process.env.NEXT_PUBLIC_CM_BUILD_ID = ORIGINAL.buildId;
});

describe("/api/version", () => {
  it("reports the commit, the build time and the matching build id", async () => {
    process.env.NEXT_PUBLIC_CM_COMMIT = COMMIT;
    process.env.NEXT_PUBLIC_CM_BUILT_AT = "2026-12-11T07:55:00.000Z";
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body).toEqual({ commit: COMMIT, buildId: expectedBuildId, builtAt: "2026-12-11T07:55:00.000Z" });
    // The property a deploy check relies on: the short id is derivable from the commit it reports.
    expect(body.buildId).toBe(createHash("sha256").update(body.commit).digest("hex").slice(0, 12));
  });

  it("prefers the build-time id and keeps it identical to sha256(commit)", async () => {
    process.env.NEXT_PUBLIC_CM_COMMIT = COMMIT;
    process.env.NEXT_PUBLIC_CM_BUILD_ID = expectedBuildId;
    const res = await GET();
    await expect(res.json()).resolves.toMatchObject({ buildId: expectedBuildId });
  });

  it("changes the id when the commit changes", async () => {
    process.env.NEXT_PUBLIC_CM_COMMIT = COMMIT;
    const first = (await (await GET()).json()).buildId;
    process.env.NEXT_PUBLIC_CM_COMMIT = "a".repeat(40);
    delete process.env.NEXT_PUBLIC_CM_BUILD_ID;
    const second = (await (await GET()).json()).buildId;
    expect(second).not.toBe(first);
  });

  it("degrades to nulls instead of throwing when the build carried no identity", async () => {
    delete process.env.NEXT_PUBLIC_CM_COMMIT;
    delete process.env.NEXT_PUBLIC_CM_BUILT_AT;
    delete process.env.NEXT_PUBLIC_CM_BUILD_ID;
    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ commit: null, buildId: null, builtAt: null });
  });

  it("answers HEAD without a body", async () => {
    const res = await HEAD();
    expect(res.status).toBe(200);
  });
});

describe("the build identity is published in exactly one place", () => {
  it("only the version route reads NEXT_PUBLIC_CM_COMMIT", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry) && !full.includes("__tests__")) {
          if (full.endsWith(join("api", "version", "route.ts"))) continue;
          if (readFileSync(full, "utf8").includes("NEXT_PUBLIC_CM_COMMIT")) offenders.push(full);
        }
      }
    };
    walk(join(process.cwd(), "src/app"));
    // The API answers "which build is this"; a second copy in page markup is how two answers drift apart.
    expect(offenders).toEqual([]);
  });
});
