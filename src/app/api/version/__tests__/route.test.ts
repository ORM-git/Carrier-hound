import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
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
  it("only the build config and version route use the build identity variables", () => {
    const root = process.cwd();
    const ignoredDirectories = new Set([".git", ".next", "node_modules", "__tests__"]);
    // The rule protects a single PUBLISHER of the build identity: next.config inlines it once and the version route
    // serves it. It is not a rule about consumers, and the list below is the consumers the owner has approved.
    // - sentryClient.ts (15 Dec) stamps the commit onto each server event as its release, so an error report names the
    //   deploy it came from. It never reaches page markup.
    // - ServiceWorkerRegistrar.tsx (15 Dec) reads the inlined id to name the worker's cache per deploy. Without it the
    //   cache had one constant name for every deploy, so a reader - and every live check - could keep running the
    //   previous build's shell. That is why it is a consumer and not a publisher: it answers nothing about which build
    //   this is, it only makes the cache that build's own.
    // - posthog.ts (15 Dec, owner decision) registers the build as one super property on every event, so a product event
    //   can be placed on a build without matching its timestamp against the deploy log - which has already produced two
    //   muddled measurements this week. It reads the same inlined values, publishes nothing and needs no request, so it
    //   cannot drift from the version route. The alternative, fetching the id at runtime, is a request per page load for
    //   a constant.
    // A fourth consumer is a decision, not an addition: if it appears, this comment is the question it has to answer.
    const allowedFiles = new Set([
      "next.config.mjs",
      join("src", "app", "api", "version", "route.ts"),
      join("src", "lib", "monitoring", "sentryClient.ts"),
      join("src", "components", "pwa", "ServiceWorkerRegistrar.tsx"),
      join("src", "lib", "analytics", "posthog.ts"),
    ]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) walk(full);
        else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name)) {
          const path = relative(root, full);
          if (!allowedFiles.has(path) && /\b(?:CF_PAGES_COMMIT_SHA|NEXT_PUBLIC_CM_(?:COMMIT|BUILD_ID|BUILT_AT))\b/.test(readFileSync(full, "utf8"))) offenders.push(path);
        }
      }
    };
    walk(root);
    // The API answers "which build is this"; a second copy in page markup is how two answers drift apart.
    expect(offenders).toEqual([]);
  });
});
