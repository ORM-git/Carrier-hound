/**
 * The codes both feed routes answer an unknown job-function name with, and the set the client reads (28 Dec 2026).
 *
 * A module of its own, with no import of the taxonomy, because the client path (src/lib/jobs/service.ts) needs these
 * three strings and nothing else: importing them from jobFunctionFilterV3 would pull the 288-name taxonomy JSON into
 * the browser bundle to compare three strings. The routes import them through jobFunctionFilterV3, which re-exports
 * this file, so there is still one spelling of each code in the tree.
 *
 * The category's code is the one row 463 shipped and keeps that spelling: a surface that already branches on it must
 * not have to learn a new one for a refusal it already handles. The other two are named to match.
 */
export type JobFunctionLevel = "category" | "section" | "pill";

export const UNKNOWN_JOB_FUNCTION_CODES: Readonly<Record<JobFunctionLevel, string>> = Object.freeze({
  category: "UNKNOWN_JOB_FUNCTION_CATEGORY",
  section: "UNKNOWN_JOB_FUNCTION_SECTION",
  pill: "UNKNOWN_JOB_FUNCTION_PILL",
});

/** The same three, for a reader that only has a response body to branch on. */
export const UNKNOWN_JOB_FUNCTION_CODE_SET: ReadonlySet<string> = new Set(Object.values(UNKNOWN_JOB_FUNCTION_CODES));
