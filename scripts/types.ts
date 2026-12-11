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
  | 'jazzhr'
  | 'rippling'
  | 'eightfold'
  | 'oracle'
  | 'pinpoint'
  | 'icims'
  | 'successfactors'
  | 'jsonld'
  | 'htmllist'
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
  job_type: 'job' | 'internship' | 'full-time' | 'part-time' | 'contract' | 'other';
  seniority?: 'entry' | 'mid' | 'senior' | 'staff' | 'lead' | 'director' | 'unknown';
  description?: string | null;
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
  /**
   * True when the source publishes no posting date and the row's own first_seen_at is the best
   * available upper bound (comeet today). The write path then omits posted_at so the column default
   * applies on insert, which is the same statement that sets first_seen_at - the application never
   * invents the timestamp. Never set this on an adapter that has a real posting field.
   */
  posted_at_from_first_seen?: boolean;
  currency?: string;
  category?: string;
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
  skipped: number;
  failed: number;
  warnings?: number;
  duplicateSkipped?: number;
  error?: string;
}

export interface IngestionRunSummary {
  startedAt: string;
  completedAt: string;
  durationSeconds: number;
  dryRun: boolean;
  totalFetched: number;
  totalInserted: number;
  totalUpdated: number;
  totalSkipped: number;
  totalFailed: number;
  /** True when one source's failed writes crossed its write-error budget (1% of its rows, floor of one row). */
  writeErrorBudgetExceeded?: boolean;
  /** Failed writes recorded inside the budget: the source kept ingesting and the shard still succeeds. */
  toleratedWriteErrors?: number;
  totalWarnings?: number;
  totalDuplicateSkipped?: number;
  sources: SourceStats[];
  cleanup: {
    markedExpired: number;
    permanentlyDeleted: number;
  };
  /** Company-logo contract: companies handed to the repair loop this run and current coverage counts. */
  logos?: { companiesSeen: number; enqueued: number | null; status: string; affectedIds: string[]; coverage: Record<string, number> | null };
}
