/**
 * The older-copy check (22 Dec 2026).
 *
 * Two PRs in a row carried an older copy of a file main had moved on, and both would have merged green while deleting
 * merged work: #2969 dropped `clearedDateWindowPatch` and `similarJobsFor`, and #3070 still had `exitDemoToPricing`,
 * which the owner's 21 Dec change had replaced with `finishDemoTour`. Neither showed up in a diff a reviewer reads,
 * because a stale file's diff looks like a small edit to a file that happens to be old.
 *
 * The rule, and it is mechanical: for a file the branch touches that MAIN also changed after the branch's base, every
 * identifier main's copy uses must still appear in the branch's copy. Identifiers rather than exports, because the two
 * that bit were local callbacks inside a component - `const finishDemoTour = useCallback(...)` is not exported and an
 * export-only check would have missed both.
 *
 * Comments are stripped before counting. Without that step the flags are English words out of a comment ("cheaper",
 * "degraded", "rather"), which is where all the noise came from the first time this ran.
 */

/** Identifiers of six characters or more: short ones (`id`, `row`, `map`) are scaffolding, not evidence. */
const IDENT = /[A-Za-z_$][\w$]{5,}/g;

/**
 * Language keywords and built-in type names. They are not evidence about a file: a branch that exports nothing at all
 * would otherwise be flagged for losing the word `export`, which says nothing about what main had.
 */
const STOP = new Set([
  "export", "import", "return", "function", "const", "async", "await", "interface", "default", "string", "number",
  "boolean", "Promise", "object", "Array", "Record", "typeof", "extends", "implements", "continue", "instanceof",
]);

export function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ")
    .replace(/\/\/.*$/gm, " ");
}

export function identifiers(src: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of stripComments(src).match(IDENT) ?? []) counts.set(m, (counts.get(m) ?? 0) + 1);
  return counts;
}

/** Identifiers main uses at least `minCount` times in this file and the branch never mentions. */
export function staleSymbols(mainSrc: string, branchSrc: string, minCount = 2): Array<{ name: string; count: number }> {
  const main = identifiers(mainSrc);
  const branch = identifiers(branchSrc);
  const out: Array<{ name: string; count: number }> = [];
  for (const [name, count] of main) {
    if (count >= minCount && !branch.has(name) && !STOP.has(name)) out.push({ name, count });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Route files Next.js treats as routes; anything else added beside a page.tsx is a stray copy. */
export const ROUTE_FILES = new Set([
  "page", "layout", "route", "loading", "error", "global-error", "not-found", "template", "default",
  "sitemap", "robots", "manifest", "icon", "apple-icon", "opengraph-image", "twitter-image",
]);

/**
 * A file the branch ADDS under src/app that is not a route file, in a directory that already has a page/layout/route.
 * #3063 carried `src/app/start/start-page.tsx` beside the real `src/app/start/page.tsx`, and the copy change lived
 * only in the stray file - a PR that looks like a change and touches nothing a reader sees.
 */
export function isStrayRouteFile(addedPath: string, allPaths: ReadonlySet<string>): boolean {
  if (!addedPath.startsWith("src/app/")) return false;
  const file = addedPath.split("/").pop() ?? "";
  const stem = file.split(".")[0];
  if (ROUTE_FILES.has(stem)) return false;
  const dir = addedPath.slice(0, addedPath.lastIndexOf("/"));
  return ["page", "layout", "route"].some((r) => allPaths.has(`${dir}/${r}.tsx`) || allPaths.has(`${dir}/${r}.ts`));
}
