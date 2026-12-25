/**
 * One plan per read, one decision per filter.
 *
 * WHY THIS EXISTS. The recommended route answers a reader from more than one query: the ranked pool, the cheap
 * recent read that serves a page when the pool loses its budget, and the deadline fallback that answers when the
 * route is out of time altogether. Each of those reads assembles its own clause list by hand, and each filter has
 * its own builder, so nothing in the code decides *where a filter goes on a given read*. That decision was simply
 * absent, and an absent decision looks exactly like a decision to drop it:
 *
 *   - 21 Dec, the cheap recent read carried no salary floor, no job type and no location. A reader whose floor
 *     excluded the newest rows got a 503 or a one-row page from a city that normally serves 25 (#3089).
 *   - 21 Dec, the deadline fallback dropped the reader's job type and level, and reported "Country gave way" for a
 *     country it was still applying (#3097, and the country half of it earlier).
 *
 * So the plan is the decision, written down once per read: every filter a reader can set lands in exactly one of
 * three places, and the type makes it impossible to leave one out.
 *
 *   query   - the read carries the filter as a PostgREST clause, in the order `READER_ORDER` gives.
 *   js      - the filter is applied to the returned rows (the authority filter), not in SQL.
 *   dropped - the read serves rows that do not satisfy the filter, and says so.
 *
 * Adding a filter to `READER_FILTERS` fails to compile until every read decides what to do with it, which is the
 * point: the three bugs above were all a filter going missing with nothing recording it.
 *
 * This module does not build the clauses. The builders stay where they are (jobFilters, experienceLevels,
 * locationFilter, eligibilityPredicate, minFilter), because they are shared with the search route and each carries
 * its own measured reason for the shape it emits. What moves here is only the *sequence* and the *coverage*.
 */

/** Every filter a reader can set that these three reads have to answer for. */
export const READER_FILTERS = [
  "category",
  "location",
  "job_type",
  "seniority",
  "work_model",
  "date",
  "salary",
  "eligibility",
  // The word the reader typed (25 Dec 2026). It was missing from this list, and a filter that is not in the list is a
  // filter no read has to answer for: the pool carried it and the cheap, country-bounded and deadline reads dropped it
  // without saying so, so a degraded search served the newest rows in the corpus under the reader's query. Adding it
  // here is what makes every read decide, at compile time, from now on.
  "search",
] as const;

export type ReaderFilter = (typeof READER_FILTERS)[number];

/** Where a read carries a filter: in the query, on the rows, or not at all. */
export type Carry = "query" | "js" | "dropped";

export type ReaderRead = "pool" | "cheap" | "deadline";

/**
 * The decision table. `Record<ReaderFilter, Carry>` is deliberate: a new filter cannot be added to
 * `READER_FILTERS` without every read stating what it does with it.
 *
 * The pool's `eligibility: "js"` is not a claim that the pool never asks about eligibility. It applies the full
 * eligibility predicate to the rows it returned (the authority filter), and additionally probes with a narrower
 * indexed subset when that is affordable - an optimisation that may be omitted for a location read without
 * changing the answer. The decision recorded here is the one that always holds.
 */
export const READER_DECISIONS: Record<ReaderRead, Record<ReaderFilter, Carry>> = {
  pool: {
    category: "query",
    location: "query",
    job_type: "query",
    seniority: "query",
    work_model: "query",
    date: "query",
    salary: "query",
    eligibility: "js",
    // Carried by step 13 of the pool query, outside this plan, and by nothing else before 25 Dec.
    search: "query",
  },
  cheap: {
    category: "query",
    location: "query",
    job_type: "query",
    seniority: "dropped",
    work_model: "dropped",
    date: "dropped",
    salary: "query",
    eligibility: "query",
    search: "query",
  },
  deadline: {
    category: "query",
    location: "query",
    job_type: "query",
    seniority: "query",
    work_model: "dropped",
    date: "dropped",
    salary: "query",
    eligibility: "query",
    search: "query",
  },
};

/**
 * The order each read applies its clauses in, which is part of the query's meaning: Postgres plans the predicate in
 * this order and an index is chosen for the shape it sees. A loop that emits the same predicates in a different order
 * is a behaviour change with no failing cell, so the order is data here and pinned by a cell per read.
 */
export const READER_ORDER: Record<ReaderRead, ReaderFilter[]> = {
  // Pool: category, eligibility prefilter, saved countries, location, job type, level/experience, work model, date,
  // salary - the order route.ts has built this query in since the filters were added.
  // The term sits where step 13 applies it: after the date filter and before the salary floor.
  pool: ["category", "eligibility", "location", "job_type", "seniority", "work_model", "date", "search", "salary"],
  // Cheap recent read: eligibility, category, salary, job type, location, search. The term is LAST on purpose: every
  // clause before it keeps the position it had, so the query this read has always sent is unchanged for a reader who
  // typed nothing, and the plan's own order note stays true.
  cheap: ["eligibility", "category", "salary", "job_type", "location", "search"],
  // Deadline fallback: category, location, job type, seniority, eligibility, salary, search. Appended for the same
  // reason - the assembled query is byte-identical for a reader with no term.
  deadline: ["category", "location", "job_type", "seniority", "eligibility", "salary", "search"],
};

/** What a caller can supply: one applier per filter it is able to carry on this request. */
export type ReaderClauseSteps = Partial<Record<ReaderFilter, (query: any) => any>>;

export type ReaderClausePlan = {
  read: ReaderRead;
  decisions: Record<ReaderFilter, Carry>;
  /** The appliers to run, in order. A filter the reader did not set contributes nothing. */
  steps: Array<{ filter: ReaderFilter; apply: (query: any) => any }>;
  /** Filters this read will not carry for this request. Derived, never hand-kept. */
  dropped: ReaderFilter[];
};

/**
 * Build a read's plan.
 *
 * `overrides` exists for the one case where the decision depends on the request rather than the read: the deadline
 * fallback carries job type and seniority only when it has a clause for them, and otherwise has to name them as
 * dropped. That is the same rule as before - what changes is that the list is computed from the decision instead of
 * kept by hand beside the read.
 */
export function readerClausePlan(
  read: ReaderRead,
  steps: ReaderClauseSteps,
  overrides?: Partial<Record<ReaderFilter, Carry>>
): ReaderClausePlan {
  const decisions = { ...READER_DECISIONS[read], ...(overrides ?? {}) };
  const order = READER_ORDER[read];
  const planned: ReaderClausePlan["steps"] = [];
  for (const filter of order) {
    if (decisions[filter] !== "query") continue;
    const apply = steps[filter];
    // No applier means the reader did not set this filter, or the read chose not to carry it this time. Only the
    // second is a drop, and a caller that wants it named passes the override.
    if (!apply) continue;
    planned.push({ filter, apply });
  }
  // A dropped filter is not in READER_ORDER (that list is what the read applies), so the drops are ordered by the
  // read's own sequence first and by the filter list after it - which is the order the relaxed header has always
  // named them in.
  const dropped = [
    ...order.filter((filter) => decisions[filter] === "dropped"),
    ...READER_FILTERS.filter((filter) => decisions[filter] === "dropped" && !order.includes(filter)),
  ];
  return { read, decisions, steps: planned, dropped };
}

/**
 * Run a plan's appliers in order. Returns the query it was given, chained.
 *
 * `insert` is for a condition that is not a reader filter but sits between two of them in the query the read has
 * always built - the cheap read's `is_active` check sits between eligibility and category. It runs before the named
 * filter's own clause, so the assembled query keeps the order it had before this module existed.
 */
export function applyReaderClauses<T>(
  query: T,
  plan: ReaderClausePlan,
  insert?: Partial<Record<ReaderFilter, (query: any) => any>>
): T {
  let chained: any = query;
  for (const step of plan.steps) {
    const before = insert?.[step.filter];
    if (before) chained = before(chained);
    chained = step.apply(chained);
  }
  return chained as T;
}

/** The filters a read carries in its query, in order. Used by the coverage cell and by nothing else. */
export function carriedInOrder(read: ReaderRead): ReaderFilter[] {
  return READER_ORDER[read].filter((filter) => READER_DECISIONS[read][filter] === "query");
}
