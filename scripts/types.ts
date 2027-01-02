import type { AiEnrichmentSummary } from '../src/lib/ingest/aiEnrichment';
export type SourceType =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'smartrecruiters'
  | 'recruitee'
  | 'workable'
  | 'breezy'
  | 'teamtailor'
  | 'personio'
  | 'bamboohr'
  | 'join'
  | 'gem'
  | 'keka'
  | 'zoho_recruit'
  | 'greythr'
  | 'freshteam'
  | 'recruiterbox'
  | 'jazzhr'
  | 'rippling'
  | 'eightfold'
  | 'oracle'
  | 'pinpoint'
  | 'icims'
  | 'successfactors'
  | 'jsonld'
  | 'htmllist'
  | 'careerspage'
  | 'kula'
  | 'comeet'
  | 'paylocity'
  | 'manatal'
  | 'careerplug'
  | 'softgarden'
  | 'embeddedjson'
  | 'jsonapi'
  | 'wpjobs'
  | 'remotive'
  | 'arbeitnow'
  | 'remoteok'
  | 'weworkremotely'
  | 'custom_rss';

export interface SourceConfig {
  id: string;
  name: string;
  type: SourceType;
  /** Company slug (for ATS endpoints) or custom URL (for RSS/APIs) */
  target: string;
  enabled: boolean;
  rateLimitMs?: number;
  /** Optional override for category / tags */
  category?: string;
}

export interface NormalizedJob {
  source: string;
  source_job_id: string;
  title: string;
  company: string;
  company_slug?: string;
  company_id?: string | null;
  location: string;
  /** Row 20: every location the source states for this vacancy, primary first. Set only from explicit source fields. */
  locations?: string[];
  country_code?: string | null;
  remote: boolean;
  remote_scope?: 'remote' | 'hybrid' | 'onsite' | 'any';
  remote_eligibility?: 'worldwide' | 'country_restricted' | 'unknown';
  job_type: 'job' | 'internship' | 'full-time' | 'part-time' | 'contract' | 'other' | null;
  // 27 Dec 2026: 'unknown' is the absence of a level, so the write path stores NULL for it (seniorityForWrite).
  // The column is nullable and the migration drops the DEFAULT 'unknown'; both shapes stay in the type so an older
  // caller that still passes 'unknown' is not a type error, and the value it means is the same one.
  seniority?: 'entry' | 'mid' | 'senior' | 'staff' | 'lead' | 'director' | 'unknown' | null;
  description?: string | null;
  /**
   * The same body, cleaned but NOT cut to the 4,000-character storage cap. Used only to derive the score's
   * inputs (skills, stated years) so a qualification listed past 4,000 characters is not invisible.
   * Never written to the database: job_descriptions keeps `description`. Absent means "same as description".
   * NULL means the adapter did not read this posting's own page on this visit, so `description`, if any, is list text.
   */
  descriptionFull?: string | null;
  skills?: string[];
  apply_url: string;
  source_url?: string | null;
  source_type?: 'ats' | 'api' | 'feed' | 'direct';
  salary_text?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_period?: 'yearly' | 'monthly' | 'hourly';
  /** True only when the source stated the period (native interval field or explicit wording); see ingestNormalization. */
  salary_period_stated?: boolean;
  currency?: string;
  category?: string;
  /** Where the category came from: the rules, the board's own label, or unknown for a row written before
   *  provenance existed. Written to jobs.category_source. */
  category_source?: 'rules' | 'source' | 'unattributed';
  /** Rules version that produced the category, written to jobs.category_model_version by the write path. */
  category_model_version?: string;
  role_category?: 'SDE' | 'AI_ML' | 'CLOUD' | 'DATA' | 'OTHER';
  company_category?: 'MNC_BIGTECH' | 'HIGH_PRODUCT_YC' | 'OTHER_STARTUPS' | 'INDIAN_IT_AND_OTHER';
  top_keywords?: string[];
  dedupe_hash?: string;
  is_remote?: boolean;
  source_priority?: 1 | 2;
  country?: string;
  posted_at?: string | null; // Source-supplied ISO string; null when missing/invalid
  expires_at?: string | null; // ISO string
  discovered_at?: string; // ISO string
  last_seen_at?: string; // ISO string
  is_active?: boolean;
  verified?: boolean;
  verified_at?: string | null;
}

export interface SourceStats {
  sourceId: string;
  sourceName: string;
  type: SourceType;
  fetched: number;
  normalized: number;
  inserted: number;
  updated: number;
  /**
   * Existing rows whose compared content already matched the payload: no content write, only a
   * batched last_seen_at heartbeat. Kept apart from `updated` so "written" keeps meaning written.
   */
  unchanged?: number;
  /** Unchanged rows whose heartbeat actually landed (unchanged - unchangedTouched = touch failures). */
  unchangedTouched?: number;
  /**
   * source_job_ids this run actually wrote (inserted or updated). Filled only when an adapter reported the bodies
   * it fetched this run, so the run can say how many of those bodies were fetched and then dropped: a body that
   * cost a request and did not land is refetched next visit, and it used to be counted as "fetched" and nothing
   * else. Optional so no other caller has to carry a set it does not use.
   */
  writtenSourceJobIds?: Set<string>;
  /** The source_job_ids whose body this fetch paid a request for; empty when the adapter's list carries the body. */
  detailFetchedIds?: string[];
  /** Update writes the guard skipped because another run had already refreshed the row after this one fetched it. */
  raceSkipped?: number;
  /** Texts this source's rows carried and the description write failed to store, after its one retry. */
  descriptionsLost?: number;
  /** Rows this source inserted with no text at all, because the board published none. Not a failure, and not silent. */
  insertedWithNoText?: number;
  /**
   * The adapter's own page log for this board, as it reported it (main, 25 Dec 2026).
   *
   * `index`, `status`, `httpStatus` and `jobsReturned` per page. It already reached `fetch_evidence`, but never
   * `ingest-report.json`, so a board that came back much smaller could not be read afterwards: nothing recorded
   * whether the last page returned zero rows with HTTP 200, which is the truncation shape every paginated adapter
   * produces. This is serialisation, not a decision.
   */
  pages?: Array<{ index: number; status: string; httpStatus: number | null; jobsReturned: number }>;
  /**
   * The read-acceptance verdict this board's fetch earned this run (28 Dec 2026), taken from the same object the
   * fetch-evidence row records so the two cannot disagree. Present only when the run built run evidence; absent means
   * the run cannot say, which must never be read as "not complete".
   *
   * This is what the per-source staleness rule needs: which boards were read WHOLE, per run, over time. Nothing else
   * in the database records the positive half of board coverage.
   */
  readComplete?: boolean;
  /** The completeness reason behind `readComplete` (`all_pages_ok_total_matches`, `total_unknown`, ...). */
  readReason?: string;
  /** The total the adapter says the board holds, when it reports one. Null for most adapters - see `pages`. */
  reportedTotal?: number | null;
  /**
   * Stored details deliberately withheld from reuse on this run, so the adapter fetches them again (about 10% per
   * visit, chosen by hash(job_id, visit)). They are the price of the reuse window: without a refresh the window serves
   * the first body we ever stored, and an edited posting is never re-read.
   */
  detailRefreshed?: number;
  /** Per compared column, how many rows in this source actually differed. The churn measurement. */
  changedColumns?: Record<string, number>;
  skipped: number;
  /** Rows whose write failed. Rows inside a failed batch or chunk count here: they went unwritten. */
  failed: number;
  /**
   * Statements that failed, which is what the write-error budget is judged on. One failed heartbeat chunk is one
   * statement and up to fifty rows, and charging the rows reads a single contended statement as fifty bad rows
   * and fails a shard the budget exists to protect. Falls back to `failed` when a caller does not set it.
   */
  failedStatements?: number;
  /**
   * Update writes that failed on contention - a lock timeout (55P03) after its retry - rather than on anything about
   * the row's data (21 Dec). Kept out of `failed` and `failedStatements` on purpose: the write-error budget exists to
   * catch a source writing bad rows, and a row another writer held says nothing about the source. Retried once at the
   * end of the shard; a row still contended after that is recorded here and left.
   */
  contended?: number;
  /**
   * Of `contended`, the rows still contended when the end-of-shard retry ran. Counted apart from `contended` so one row
   * is never counted twice, and reported in the retry log line rather than in `failed`: a row left behind by a lock is
   * still not evidence about the source.
   */
  stillContended?: number;
  /**
   * The contended rows themselves, kept with their payloads so the end-of-shard retry can write them without fetching
   * the source again. Bounded by the contended count, which is the number that used to be `failed`.
   */
  contendedRows?: Array<{ id: string; item: any; original: any }>;
  /**
   * Insert batches this source lost to a deadlock (40P01) and retried once. Counted apart from `failed` and
   * `contended` for the same reason: a deadlock is an ordering between two writers, not evidence about the source,
   * and the retry is only allowed because the upsert is keyed on (source, source_job_id). A second 40P01 is not
   * retried again and lands in `failed` (25 Dec 2026).
   */
  deadlockRetried?: number;
  /**
   * Of `failed`, the rows that failed their heartbeat and are therefore already inside `unchanged`. Counted once:
   * adding them again would grow the budget by exactly the failure volume, and a source whose every heartbeat
   * failed would then sit exactly at its own budget instead of over it.
   */
  failedUnchanged?: number;
  warnings?: number;
  duplicateSkipped?: number;
  /** Rows whose write the gate deferred: never ran, not a failure, and reported so a quiet deferral is visible. */
  deferredForGate?: number;
  error?: string;
  /**
   * The first per-row write failure's reason, kept apart from `error`.
   *
   * `error` is a source-level verdict - the fetch failed, or the site blocked us - and it stayed null on a source
   * whose rows failed to write, so a report could say "300 errors" and never say why. The write errors are counted in
   * `failed` and their messages went only to the console, which the artifact does not keep. One sample is enough to
   * name the class (a lock timeout reads nothing like a constraint violation), and the first one is kept rather than
   * the last so a cascade cannot hide the cause behind its own noise.
   */
  writeErrorSample?: string;
  /**
   * Source-level block: the site answered with a bot challenge rather than failing. Kept apart from `warnings`
   * and `failed` so a blocked board is not read as a dead one, does not count toward the disable-after-three-
   * failures rule, and stays in rotation. `error` carries the message for a block as well as for a failure.
   */
  blocked?: number;
  /** How the block was recognised: `declared` by the site, or `inferred` from a cloudflare-fronted 403/503. */
  blockKind?: 'declared' | 'inferred';
}

/** One board the board-seen pass stamped per job instead of writing a liveness row, and why (28 Dec 2026). */
export interface BoardSeenStampedBoard {
  source_key: string;
  type: string;
  reason: string;
}

export interface IngestionRunSummary {
  startedAt: string;
  completedAt: string;
  durationSeconds: number;
  dryRun: boolean;
  totalFetched: number;
  totalInserted: number;
  totalUpdated: number;
  /** Rows seen and already current: heartbeat only. The count a run would have rewritten before. */
  totalUnchanged?: number;
  totalSkipped: number;
  totalFailed: number;
  /** True when one source's failed writes crossed its write-error budget (1% of its rows, floor of one row). */
  writeErrorBudgetExceeded?: boolean;
  /** Failed writes recorded inside the budget: the source kept ingesting and the shard still succeeds. */
  toleratedWriteErrors?: number;
  totalWarnings?: number;
  /** Sources this run found blocked by a bot challenge (kept in rotation, not counted as failures). */
  totalBlocked?: number;
  totalDuplicateSkipped?: number;
  /**
   * What the write gate did this run. `statements` ran one at a time; `deferredStatements`/`deferredRows` never
   * started because the writer ahead held the gate past the wait bound, and are left for the next visit.
   */
  writeGate?: { statements: number; deferredStatements: number; deferredRows: number; maxInFlight: number };
  /** Rows the gate deferred, summed across sources. */
  totalDeferredForGate?: number;
  /** Texts a source paid a request for and could not store: its job_descriptions write failed twice. */
  totalDescriptionsLost?: number;
  /** Rows inserted with no text at all, because the board published none. */
  totalInsertedWithNoText?: number;
  sources: SourceStats[];
  cleanup: {
    markedExpired: number;
    permanentlyDeleted: number;
  };
  /**
   * Boards this run declined to judge for disappearance (22 Dec 2026): the listing was capped, partial or failed, so
   * no stored row was expired against it. Carried on the run and in the artifact because declining is the correct
   * behaviour and must still be visible - a run that skips four hundred boards otherwise reads as a clean success.
   */
  expirySkipped?: Array<{ source_key: string; type: string; target: string; reason: 'incomplete' }>;
  /**
   * Boards this run handed to the per-job stamping path instead of writing one liveness row (28 Dec 2026), with the
   * reason the board-seen pass gave for declining. That reason was computed and then thrown away, so a board that
   * stopped being shielded was indistinguishable from one that stopped being read. Same shape and same rule as
   * `expirySkipped`: absent means the run had nothing to record, never that it could not say.
   */
  boardSeenStamped?: BoardSeenStampedBoard[];
  /** Ingest-side AI enrichment (category only): rows the model covered, rows left on rules, and why it stopped. */
  aiEnrichment?: AiEnrichmentSummary;
  /** Company-logo contract: companies handed to the repair loop this run and current coverage counts. */
  logos?: { companiesSeen: number; enqueued: number | null; status: string; affectedIds: string[]; coverage: Record<string, number> | null };
}
