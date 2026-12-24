/**
 * Every path that can put a job row in front of a reader, and what each one owes the open-row rule.
 *
 * Row 152: the rule for which rows are open to a signed-in Free reader was re-derived on every path that builds a feed,
 * and it was wrong in five places in one day - the ranked page opened five, the deadline fallback opened none, a page
 * served after a resume was accepted opened all of them, the search route and the client-side pool path opened none, and
 * the client fold dropped one of the five the server had opened. Each was fixed where it was found, which is why
 * finding them took a day of live walks.
 *
 * `openRowIdsForPage` and `enforceOpenRowCount` are the one place the rule lives. This file is the one place the list
 * of paths lives, so a producer added without the rule fails a test instead of a reader.
 *
 * A grep is the instinct here and a grep is wrong: eleven files write a masking decision and only six of them are feed
 * paths, so "every file with `comp_masked:`" is noisy enough that the next person turns it off. Instead every entry
 * states why it is what it is, and an exemption carries the source fact that makes it true - a claim nobody checks is
 * the thing that rots.
 *
 * What an empty audit does not mean. Every check in `auditFeedMasking` judges the entries that are in the list. A new
 * file is caught because it is absent from it, and a producer relabelled `exempt` is caught because the rule calls are
 * read from this canonical list rather than from the one a caller passes in. Deleting an entry is a third move, and no
 * check catches it. Remove the `deadlineFallback.ts` entry, or both `src/app/jobs/page.tsx` entries, and the audit comes
 * back empty while those files still serve rows and still call the rule: neither is a `route.ts`, so `unclassifiedRoute`
 * never looks at them, and neither writes `comp_masked`, so `unclassifiedMaskWriter` never does either. An empty result
 * therefore says "every entry still in this list is still true", not "every path is classified". Catching a deletion
 * needs the set of files enumerated from something other than this list, which is a change nobody has made yet.
 */
export type FeedPathKind = "producer" | "exempt" | "no-rows";

export interface FeedPath {
  /** Path from the repo root. */
  file: string;
  kind: FeedPathKind;
  /**
   * For a producer: the text that proves it applies the shared rule. Required for `producer`, ignored otherwise.
   */
  rule?: string;
  /** Why this file is a producer, or why the rule does not apply to it. */
  why: string;
  /**
   * For an exemption: the source fact that makes the reason true. If the reason stops holding, this stops matching and
   * the audit fails rather than quietly excusing a path that has changed.
   */
  proves?: (source: string) => boolean;
  /**
   * For an exemption: a source that makes `proves` FALSE.
   *
   * Required, and the reason is the whole point of this field. The guard's first version caught a sixth producer and
   * not a downgraded one: relabel a registered producer `exempt` and it went green, which makes the guard defeatable
   * by the exact person it is meant to slow down, because the natural response to a red is to classify the thing that
   * caused it. An exemption has to be a claim someone could be wrong about - if no fixture can make its reason false,
   * it is not an exemption, it is a hole with a comment.
   */
  falsifiedBy?: string;
  /** The suite that pins the behaviour, when one exists. */
  assertedBy?: string;
}

export const FEED_PATHS: FeedPath[] = [
  // Producers: they serve rows and must apply the shared rule.
  {
    file: "src/app/api/jobs/recommended/route.ts",
    kind: "producer",
    rule: "openRowIdsForPage(",
    why: "the ranked page: chooses which of page one's rows are open for a signed-in Free reader",
  },
  {
    file: "src/app/api/jobs/recommended/route.ts",
    kind: "producer",
    rule: "enforceOpenRowCount(",
    why: "the ranked page: the boundary that re-masks every row past the open five, whatever the builder did",
  },
  {
    file: "src/app/api/jobs/search/route.ts",
    kind: "producer",
    rule: "openRowIdsForPage(",
    why: "the search page: the same choice, from the rows search served",
  },
  {
    file: "src/app/api/jobs/search/route.ts",
    kind: "producer",
    rule: "enforceOpenRowCount(",
    why: "the search page: the same boundary",
  },
  {
    file: "src/lib/jobs/deadlineFallback.ts",
    kind: "producer",
    rule: "openRowIdsForPage(",
    why: "the deadline fallback: the path that opened none live on 19 Dec and served a Free reader all-masked cards",
  },
  {
    file: "src/app/jobs/page.tsx",
    kind: "producer",
    rule: "openRowsFirst(",
    why: "the client list: the invariant that open rows sit above masked ones after the merge, cap and category order",
  },
  {
    file: "src/app/jobs/page.tsx",
    kind: "producer",
    rule: "listedCardRows(",
    why: "the client fold: one card per role, and the path that dropped one of the server's five open rows",
  },
  {
    file: "src/lib/jobs/openingsByCard.ts",
    kind: "producer",
    rule: "export function listedCardRows",
    why: "the fold itself: where an opened row has to survive being merged into its role's card",
  },
  {
    file: "src/lib/jobs/openRows.ts",
    kind: "producer",
    rule: "export function openRowIdsForPage",
    why: "the rule itself",
  },
  {
    file: "src/lib/jobs/lockedFields.ts",
    kind: "producer",
    rule: "comp_masked:",
    why: "the mask: the one helper that builds a masked row in the caller's own shape",
  },

  // Route handlers that are not producers, each with the fact that makes that true.
  {
    file: "src/app/api/jobs/pro/route.ts",
    kind: "exempt",
    why: "paid-only: it has no masking decision in it at all, so it cannot serve a masked row",
    proves: (source) => !source.includes("comp_masked"),
    falsifiedBy: "const row = { id: '1', comp_masked: false };",
  },
  {
    file: "src/app/api/jobs/top10/route.ts",
    kind: "exempt",
    why: "a non-Pro reader gets an empty list before any row is built, so only a paid reader reaches the payload",
    proves: (source) => /if\s*\(\s*!entitlement\.isPro\s*\)/.test(source) && /jobs:\s*\[\s*\]/.test(source),
    falsifiedBy: "if (!entitlement.isPro) { return Response.json({ error: 'Pro only' }); }",
    assertedBy: "src/lib/__tests__/paidGatingMatrix.test.ts",
  },
  {
    file: "src/app/api/jobs/demo/route.ts",
    kind: "exempt",
    why: "the demo opens its own five through the demo corpus rather than the shared rule",
    proves: (source) => source.includes("demoCorpusPage") || source.includes("demoCard"),
    falsifiedBy: "export async function GET() { return Response.json({ jobs: rows }); }",
    assertedBy: "src/app/api/jobs/__tests__/demoRoutes.test.ts",
  },
  {
    file: "src/app/api/jobs/capabilities/route.ts",
    kind: "no-rows",
    why: "a capability list, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/categories/route.ts",
    kind: "no-rows",
    why: "the category taxonomy, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/countries/route.ts",
    kind: "no-rows",
    why: "the country list, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/demo/session/route.ts",
    kind: "no-rows",
    why: "the demo session handshake, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/job-functions/route.ts",
    kind: "no-rows",
    why: "the job-function taxonomy: its `jobs` fields are counts per section, not rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/job-functions/count/route.ts",
    kind: "no-rows",
    why: "the job-function count: one number from jobs_matching_job_function_count, no row served and nothing to mask",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/skill-suggestions/route.ts",
    kind: "no-rows",
    why: "skill suggestions, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/suggest/route.ts",
    kind: "no-rows",
    why: "title suggestions, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },
  {
    file: "src/app/api/jobs/suggested-searches/route.ts",
    kind: "no-rows",
    why: "saved search suggestions, no rows",
    proves: (source) => !source.includes("comp_masked"),
  },

  // Non-route files that write a masking decision but do not serve a page.
  {
    file: "src/lib/jobs/feedMaskingPaths.ts",
    kind: "exempt",
    why: "this list: the only mask it names is the pattern it matches and the examples in its comments",
    proves: (source) => source.includes("export function writesAMask"),
    falsifiedBy: "export const nothing = 1;",
  },
  {
    file: "src/lib/demo/demoCorpusPage.ts",
    kind: "exempt",
    why: "the demo's corpus: its own five open cards, not a served feed page",
    proves: (source) => source.includes("comp_masked"),
    falsifiedBy: "export const rows: unknown[] = [];",
    assertedBy: "src/lib/demo/__tests__/demoWindow.test.ts",
  },
  {
    file: "src/lib/demo/demoCard.ts",
    kind: "exempt",
    why: "the demo's card shape: where the demo's own open five are built",
    proves: (source) => source.includes("comp_masked"),
    falsifiedBy: "export const rows: unknown[] = [];",
  },
  {
    file: "src/lib/jobs/service.ts",
    kind: "exempt",
    why: "the row type and the builder that carries `comp_masked` through; it decides nothing",
    proves: (source) => source.includes("comp_masked"),
    falsifiedBy: "export type Job = { id: string };",
  },
  {
    file: "src/lib/tracker/storage.ts",
    kind: "exempt",
    why: "the tracker's stored applications, which are not a feed page",
    proves: (source) => source.includes("comp_masked"),
    falsifiedBy: "export const applications: unknown[] = [];",
  },
  {
    file: "src/components/dashboard/WhyMatchPanel.tsx",
    kind: "exempt",
    why: "a display component reading the flag the server already decided",
    proves: (source) => source.includes("comp_masked"),
    falsifiedBy: "export const Panel = () => null;",
  },
];

/** This module: it names every rule in order to list it, which is not the same as calling one. */
const REGISTRY_FILE = "src/lib/jobs/feedMaskingPaths.ts";

export interface SourceFile {
  path: string;
  source: string;
}

export interface FeedMaskingAudit {
  /** A route handler that is in neither list: the sixth producer, before it ships. */
  unclassifiedRoute: string[];
  /** A file that writes a masking decision and is in neither list. */
  unclassifiedMaskWriter: string[];
  /** A registered producer that no longer contains the rule text it owes. */
  producerStoppedApplying: string[];
  /** An exemption whose reason no longer holds, or a registered file that is gone. */
  staleClaim: string[];
  /** An exemption with no falsifier: a claim nobody could be wrong about. */
  exemptionWithoutFalsifier: string[];
  /** An exemption whose own counter-fixture still satisfies it, so the predicate does not discriminate. */
  exemptionNotFalsifiable: string[];
  /**
   * A path excused as `exempt` or `no-rows` that contains a producer's rule call anyway.
   *
   * This is the downgrade the first version of the guard missed: relabel a registered producer and it went green. A
   * file that calls the rule is a producer whatever the list says about it.
   */
  excusedButAppliesTheRule: string[];
}

/** Does this source decide a row's mask? An object-literal write or an assignment - a read is not a decision. */
export function writesAMask(source: string): boolean {
  return /\bcomp_masked\s*[:=](?!=)/.test(source);
}

/**
 * Judge the tree against the list.
 *
 * The caller enumerates from disk (`routeFiles` = every `route.ts` under the jobs API, `maskWriters` = every non-test
 * source file that writes a mask), so a test can hand it a synthetic sixth producer and watch it fail.
 */
export function auditFeedMasking(input: {
  /** Every source file the caller read, keyed by repo-relative path. */
  sources: SourceFile[];
  /** The paths of every route handler under the jobs API, read from the directory rather than from this list. */
  routeFiles: string[];
  /** The paths of every non-test source file that writes a masking decision. */
  maskWriters: string[];
  paths?: FeedPath[];
}): FeedMaskingAudit {
  const paths = input.paths ?? FEED_PATHS;
  const sources = new Map<string, string>();
  for (const file of input.sources) sources.set(file.path, file.source);
  const known = new Set(paths.map((entry) => entry.file));

  const unclassifiedRoute = input.routeFiles.filter((route) => !known.has(route));

  const unclassifiedMaskWriter = input.maskWriters.filter(
    (path) => !known.has(path) && writesAMask(sources.get(path) ?? "")
  );

  const producers = paths.filter((entry) => entry.kind === "producer");

  const producerStoppedApplying = producers
    .filter((entry) => {
      const source = sources.get(entry.file);
      // A producer the caller did not read this run is not proven, rather than silently passing.
      return source === undefined || !entry.rule || !source.includes(entry.rule);
    })
    .map((entry) => `${entry.file} :: ${entry.rule ?? "(no rule named)"}`);

  const staleClaim = paths
    .filter((entry) => {
      const source = sources.get(entry.file);
      if (source === undefined) return true;
      if (entry.kind === "exempt" && entry.proves && !entry.proves(source)) return true;
      return false;
    })
    .map((entry) => `${entry.file} :: ${entry.why}`);

  const exemptions = paths.filter((entry) => entry.kind === "exempt");

  const exemptionWithoutFalsifier = exemptions
    .filter((entry) => !entry.proves || !entry.falsifiedBy)
    .map((entry) => entry.file);

  const exemptionNotFalsifiable = exemptions
    .filter((entry) => entry.proves && entry.falsifiedBy && entry.proves(entry.falsifiedBy))
    .map((entry) => entry.file);

  // The rule CALLS only, taken from the canonical registry rather than from the caller's list: a relabelled entry
  // would otherwise remove its own rule from the set and excuse itself. `comp_masked:` is a producer's rule text too,
  // and the demo legitimately writes masks while building its own five, so including it would fail the demo for being
  // what it is. This module is skipped because it must name every rule to list it - the list is the one file that
  // contains the text without calling it.
  const ruleCalls = FEED_PATHS.filter((entry) => entry.kind === "producer")
    .map((entry) => entry.rule)
    .filter((rule): rule is string => Boolean(rule) && rule !== "comp_masked:");
  const excusedButAppliesTheRule = paths
    .filter((entry) => entry.kind !== "producer" && entry.file !== REGISTRY_FILE)
    .filter((entry) => {
      const source = sources.get(entry.file);
      return source !== undefined && ruleCalls.some((rule) => source.includes(rule));
    })
    .map((entry) => entry.file);

  return {
    unclassifiedRoute,
    unclassifiedMaskWriter,
    producerStoppedApplying,
    staleClaim,
    exemptionWithoutFalsifier,
    exemptionNotFalsifiable,
    excusedButAppliesTheRule,
  };
}
