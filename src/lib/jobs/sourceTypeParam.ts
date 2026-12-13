/**
 * The Job Source filter's value set, and one parse rule for every route that accepts it.
 *
 * The drawer and the phone sheet offer exactly three: Direct Portals (ats), Employer Career Pages
 * (direct), Aggregated Feeds (aggregator). Anything else is a caller's mistake, not a search: before
 * this, an unknown value fell through to `source_type = <value>` in the recommended route (a clean
 * 200 with zero rows, indistinguishable from "nothing matches") and to a raw substring OR in the
 * search route. Both are silent lies, so both routes now answer 400 the way an unknown category
 * already does.
 */
export const SOURCE_TYPE_VALUES = ["employer", "aggregators"] as const;
export type SourceTypeValue = (typeof SOURCE_TYPE_VALUES)[number];

/**
 * The three values the chips used before this split, kept as aliases so an old URL or a saved filter keeps working.
 * "ats" and "direct" both become Employer: whether the employer posts on their own domain or on an ATS-hosted board is
 * an implementation detail of their hiring, not a distinction a reader can act on. "aggregator" becomes Aggregators.
 */
export const LEGACY_SOURCE_TYPE_ALIASES: Record<string, SourceTypeValue> = {
  ats: "employer",
  direct: "employer",
  aggregator: "aggregators",
};

export type SourceTypeParse =
  | { kind: "none" }
  | { kind: "ok"; value: SourceTypeValue }
  | { kind: "unknown"; raw: string };

export function parseSourceTypeParam(raw: string | null | undefined): SourceTypeParse {
  const value = (raw || "").trim().toLowerCase();
  if (!value || value === "all") return { kind: "none" };
  if ((SOURCE_TYPE_VALUES as readonly string[]).includes(value)) return { kind: "ok", value: value as SourceTypeValue };
  const legacy = LEGACY_SOURCE_TYPE_ALIASES[value];
  if (legacy) return { kind: "ok", value: legacy };
  return { kind: "unknown", raw: value };
}

/**
 * Which chip each stored `source_type` belongs to.
 *
 * Data-driven on purpose. The chips used to be hand-written OR lists - `source_type.eq.ats OR source.ilike.%board% OR
 * %greenhouse% OR %lever% OR %ashby%` for one, `source_type.eq.direct OR source_type.eq.ats` for another - and they
 * covered three of the twelve values `jobs.source_type` actually uses. Measured on 13 Dec 2026: 17,967 active rows
 * were unreachable from any chip (arbeitnow 7,694, workday 3,892, amazon 3,193, smartrecruiters 1,962, jobspy 985,
 * microsoft 241), and "Aggregator" showed 1,434 rows for a category of roughly 10,100.
 *
 * Mapped by `source_type` and never by host. A company domain can proxy an ATS -
 * `tulip.co/careers/job-posting/?gh_jid=8036932003` is `direct` by its column and a Greenhouse board in fact - so a
 * host rule is the one thing that gets that row wrong. Classification behind each entry comes from the `source_url`
 * host of ten sample rows per bucket.
 */
export const SOURCE_TYPE_BUCKET: Record<string, SourceTypeValue> = {
  // ATS-hosted employer boards: boards.greenhouse.io, jobs.ashbyhq.com, apply.workable.com, jobs.lever.co,
  // jobs.smartrecruiters.com, *.myworkdayjobs.com, amazon.jobs, careers.microsoft.com.
  ats: "employer",
  workday: "employer",
  greenhouse: "employer",
  ashby: "employer",
  lever: "employer",
  amazon: "employer",
  microsoft: "employer",
  smartrecruiters: "employer",
  // The company's own careers domain: careers.nebius.com, temporal.io, filevine.com, citrusbug.com.
  direct: "employer",
  // Aggregator feeds: arbeitnow, remoteOK, weworkremotely, remotive, and jobspy imports (hidden from every surface by
  // VISIBLE_SOURCE_FILTER, but still claimed here so the vocabulary has no orphans).
  feed: "aggregators",
  api: "aggregators",
  aggregator: "aggregators",
  arbeitnow: "aggregators",
  jobspy: "aggregators",
};

/** The `source_type` values one chip answers for. */
export function sourceTypesForBucket(bucket: SourceTypeValue): string[] {
  return Object.entries(SOURCE_TYPE_BUCKET)
    .filter(([, assigned]) => assigned === bucket)
    .map(([sourceType]) => sourceType)
    .sort();
}
