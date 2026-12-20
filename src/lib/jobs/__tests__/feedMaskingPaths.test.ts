import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { FEED_PATHS, auditFeedMasking, writesAMask, type FeedPath, type SourceFile } from "../feedMaskingPaths";

/**
 * The guard row 152 asked for: a test that fails on a sixth producer.
 *
 * The rule for which rows are open to a signed-in Free reader was wrong in five places in one day, each found by a live
 * walk. Fixing each where it was found is not the fix; a producer added tomorrow that re-derives the rule is the same
 * defect with a new name. So the list of paths lives in `feedMaskingPaths.ts` with a reason per entry, the route
 * directory is enumerated from disk rather than from the list, and anything unclassified fails here.
 */

const ROOT = path.resolve(__dirname, "../../../..");

function read(relPath: string): SourceFile {
  return { path: relPath, source: fs.readFileSync(path.join(ROOT, relPath), "utf8") };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      walk(rel, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

/** Every route handler under the jobs API, from the directory - not from the list this test is checking. */
function routeFiles(): string[] {
  const dir = "src/app/api/jobs";
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const next = `${rel}/${entry.name}`;
      if (entry.isDirectory()) visit(next);
      else if (entry.name === "route.ts") out.push(next);
    }
  };
  visit(dir);
  return out.sort();
}

const allSources = () => walk("src").map(read);

describe("every path that can serve a job row is classified, and the producers apply the rule", () => {
  it("has no unclassified route, no unclassified mask writer, no producer that stopped applying the rule, and no stale claim", () => {
    const sources = allSources();
    const routes = routeFiles();
    expect(routes.length, "the route enumeration found nothing - the walk is broken, not the tree").toBeGreaterThan(5);

    const byPath = new Map(sources.map((file) => [file.path, file.source]));
    const maskWriters = sources.filter((file) => writesAMask(file.source)).map((file) => file.path);

    const audit = auditFeedMasking({ sources, routeFiles: routes, maskWriters });
    expect(audit.unclassifiedRoute, "a route handler that serves rows is in neither list").toEqual([]);
    expect(audit.unclassifiedMaskWriter, "a file that decides a mask is in neither list").toEqual([]);
    expect(audit.producerStoppedApplying, "a registered producer no longer applies the shared rule").toEqual([]);
    expect(audit.staleClaim, "an exemption's reason no longer holds, or a registered file is gone").toEqual([]);
    expect(audit.exemptionWithoutFalsifier, "an exemption has no falsifier, so it is a claim nobody could be wrong about").toEqual([]);
    expect(audit.exemptionNotFalsifiable, "an exemption's own counter-fixture still satisfies it").toEqual([]);
    expect(audit.excusedButAppliesTheRule, "a path is excused but still calls a producer's rule").toEqual([]);

    // The two lists have to be describing the same tree the assertions above just read.
    expect(byPath.size).toBe(sources.length);
  });

  it("fails on a sixth producer: a new route handler that is in neither list", () => {
    // The point of the guard, stated as a case rather than as a comment: a route handler that appears tomorrow and
    // decides a mask has to be classified before this suite goes green again.
    const sources = allSources();
    const routes = [...routeFiles(), "src/app/api/jobs/new-feed/route.ts"];
    sources.push({
      path: "src/app/api/jobs/new-feed/route.ts",
      source: "export async function GET() { return Response.json({ jobs: [{ id: '1', comp_masked: true }] }); }",
    });
    const audit = auditFeedMasking({ sources, routeFiles: routes, maskWriters: [] });
    expect(audit.unclassifiedRoute).toContain("src/app/api/jobs/new-feed/route.ts");
  });

  it("fails on a new masking writer outside the API: a client path that decides a mask", () => {
    const sources = allSources();
    const newWriter = "src/lib/jobs/newPoolPath.ts";
    sources.push({ path: newWriter, source: "export const row = (j: any) => ({ ...j, comp_masked: false });" });
    const audit = auditFeedMasking({ sources, routeFiles: routeFiles(), maskWriters: [newWriter] });
    expect(audit.unclassifiedMaskWriter).toContain(newWriter);
  });

  it("fails when a registered producer stops applying the rule", () => {
    const paths: FeedPath[] = [
      { file: "src/lib/jobs/openRows.ts", kind: "producer", rule: "export function openRowIdsForPage", why: "the rule itself" },
    ];
    const audit = auditFeedMasking({
      sources: [{ path: "src/lib/jobs/openRows.ts", source: "export const nothing = 1;" }],
      routeFiles: [],
      maskWriters: [],
      paths,
    });
    expect(audit.producerStoppedApplying).toEqual(["src/lib/jobs/openRows.ts :: export function openRowIdsForPage"]);
  });

  it("fails when a registered producer is relabelled as exempt", () => {
    // The finding the keeper surfaced on #2961: the first guard caught a sixth producer and not a downgraded one, so
    // the natural response to its red - reclassify the thing that caused it - walked around it. A file that calls the
    // rule is a producer whatever the list says.
    const source = "const openRowSet = new Set(openRowIdsForPage(servedRows, { enabled: true, page: 1 }));";
    const relabelled: FeedPath[] = [
      {
        file: "src/lib/jobs/deadlineFallback.ts",
        kind: "exempt",
        why: "claimed to be excused",
        proves: (s) => s.includes("openRowIdsForPage"),
        falsifiedBy: "export const nothing = 1;",
      },
    ];
    const audit = auditFeedMasking({
      sources: [{ path: "src/lib/jobs/deadlineFallback.ts", source }],
      routeFiles: [],
      maskWriters: [],
      paths: relabelled,
    });
    expect(audit.excusedButAppliesTheRule).toEqual(["src/lib/jobs/deadlineFallback.ts"]);
  });

  it("fails on an exemption with no falsifier, and on one whose fixture still satisfies it", () => {
    // An exemption whose predicate cannot be made false by any fixture is not an exemption, it is a hole with a
    // comment. Both halves: a missing fixture, and a fixture the predicate shrugs off.
    const noFalsifier: FeedPath[] = [
      { file: "src/lib/jobs/openRows.ts", kind: "exempt", why: "no fixture", proves: (s) => s.includes("openRowIdsForPage") },
    ];
    const noFalsifierAudit = auditFeedMasking({
      sources: [{ path: "src/lib/jobs/openRows.ts", source: "export const x = 1;" }],
      routeFiles: [],
      maskWriters: [],
      paths: noFalsifier,
    });
    expect(noFalsifierAudit.exemptionWithoutFalsifier).toEqual(["src/lib/jobs/openRows.ts"]);

    const toothless: FeedPath[] = [
      { file: "src/lib/jobs/openRows.ts", kind: "exempt", why: "always true", proves: () => true, falsifiedBy: "anything" },
    ];
    const toothlessAudit = auditFeedMasking({
      sources: [{ path: "src/lib/jobs/openRows.ts", source: "export const x = 1;" }],
      routeFiles: [],
      maskWriters: [],
      paths: toothless,
    });
    expect(toothlessAudit.exemptionNotFalsifiable).toEqual(["src/lib/jobs/openRows.ts"]);
  });

  it("fails when an exemption's reason stops holding", () => {
    // top10 is excused because a non-Pro reader gets an empty list. If that branch goes away, the excuse is a lie and
    // this fails - which is the difference between an exemption and a comment.
    const top10 = FEED_PATHS.find((entry) => entry.file === "src/app/api/jobs/top10/route.ts");
    expect(top10?.kind).toBe("exempt");
    const audit = auditFeedMasking({
      sources: [{ path: "src/app/api/jobs/top10/route.ts", source: "export async function GET() { return Response.json({ jobs: rows }); }" }],
      routeFiles: ["src/app/api/jobs/top10/route.ts"],
      maskWriters: [],
      paths: [top10!],
    });
    expect(audit.staleClaim.length).toBe(1);
    expect(audit.staleClaim[0]).toContain("top10");
  });
});
