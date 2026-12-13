// Admin: every record the database holds for one user, in one read-only call. Each section is fetched independently and
// fails soft (status "unavailable") so a table that is missing in an environment never breaks the page.
// Heavy or sensitive-body columns (raw resume text, parsed resume JSON, tailored resume bodies) are never returned: the
// admin sees that they exist and when they were created, not their contents.
export const USER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REDACTED_COLUMNS = ["raw_resume_text", "experience_json", "education_json", "tailored_data", "cover_letter_data", "matched_jobs", "storage_path", "response_payload"];

interface SectionSpec { key: string; table: string; userCol: string; orderCol: string | null; limit: number; single?: boolean; columns?: string[]; /** Repo-schema columns this database has never had. */ unavailableColumns?: string[] }

export const SECTION_SPECS: SectionSpec[] = [
  { key: "profile", table: "profiles", userCol: "user_id", orderCol: null, limit: 1, single: true, columns: ["user_id", "full_name", "target_roles", "created_at", "onboarding_completed_at"] },
  { key: "preferences", table: "user_preferences", userCol: "user_id", orderCol: null, limit: 1, single: true, columns: ["user_id", "roles", "categories", "experience_level", "employment_types", "locations", "remote_preference", "work_auth", "min_salary", "salary_currency", "daily_digest_opt_in", "onboarding_completed", "created_at", "updated_at", "eligibility_filter", "deleted_at", "row_version", "country", "country_code", "work_models", "date_posted", "excluded_titles", "included_companies", "excluded_companies"] },
  { key: "candidateProfile", table: "candidate_profiles", userCol: "user_id", orderCol: null, limit: 1, single: true, columns: ["user_id", "name", "email", "phone", "headline", "summary", "skills", "certifications", "confirmed_at", "created_at", "updated_at", "location", "deleted_at", "row_version"] },
  { key: "subscription", table: "subscriptions", userCol: "user_id", orderCol: "created_at", limit: 5, columns: ["id", "user_id", "provider", "customer_id", "subscription_id", "plan_id", "currency", "amount", "status", "current_period_start", "current_period_end", "grace_period_end", "cancel_at_period_end", "metadata", "created_at", "updated_at"] },
  { key: "payments", table: "payment_orders", userCol: "user_id", orderCol: "created_at", limit: 100, columns: ["id", "user_id", "provider", "provider_order_id", "plan_code", "addon_code", "amount_paise", "currency", "status", "created_at", "paid_at", "mode", "metadata"] },
  { key: "addonCredits", table: "user_addon_credits", userCol: "user_id", orderCol: "created_at", limit: 50, columns: ["id", "user_id", "pack_code", "sets_total", "sets_remaining", "expires_at", "created_at", "order_id"] },
  { key: "pageViews", table: "page_views", userCol: "user_id", orderCol: "created_at", limit: 500, columns: ["id", "path", "user_id", "referrer", "ip_hash", "user_agent", "created_at", "deleted_at"] },
  { key: "userEvents", table: "user_events", userCol: "user_id", orderCol: "created_at", limit: 1000, columns: ["id", "user_id", "event_type", "path", "session_id", "properties", "client_ts", "created_at"] },
  { key: "funnelEvents", table: "funnel_events", userCol: "user_id", orderCol: "created_at", limit: 200, columns: ["id", "event", "user_id", "anonymous_id", "path", "ip_hash", "metadata", "created_at"] },
  { key: "applications", table: "applications", userCol: "user_id", orderCol: "created_at", limit: 300, columns: ["id", "user_id", "job_id", "company", "title", "location", "salary_text", "apply_url", "stage", "notes", "applied_at", "follow_up_at", "created_at", "updated_at", "deleted_at", "row_version"] },
  // Only columns production has. job_posting_id, notes and updated_at come from 20261116b (never applied), so
  // selecting them made this read fail on every production request; the section now asks for what exists and
  // reports the rest as unavailable instead of spending four round trips rediscovering the drift.
  { key: "savedJobs", table: "saved_jobs", userCol: "user_id", orderCol: "created_at", limit: 300, columns: ["id", "user_id", "job_id", "created_at", "deleted_at"], unavailableColumns: ["job_posting_id", "notes", "updated_at"] },
  { key: "resumes", table: "resumes", userCol: "user_id", orderCol: "created_at", limit: 50, columns: ["id", "user_id", "file_name", "mime_type", "size_bytes", "created_at", "updated_at", "deleted_at", "row_version"] },
  { key: "onboardingResume", table: "onboarding_resume_uploads", userCol: "user_id", orderCol: "uploaded_at", limit: 5, columns: ["user_id", "file_name", "mime_type", "size_bytes", "uploaded_at"] },
  // Status only: the parsed JSON is in REDACTED_COLUMNS, so this section says whether the resume was read and
  // when, which is what support needs to answer "why does this account look like it has no resume".
  { key: "onboardingResumeParse", table: "onboarding_resume_profiles", userCol: "user_id", orderCol: null, limit: 1, single: true, columns: ["user_id", "parse_status", "parse_source", "failure_reason", "source_storage_path", "created_at", "updated_at"] },
  { key: "tailoredResumes", table: "tailored_resumes", userCol: "user_id", orderCol: "created_at", limit: 100, columns: ["id", "user_id", "job_id", "job_title", "company", "ats_score", "created_at", "updated_at", "deleted_at"] },
  { key: "aiGenerations", table: "ai_generations", userCol: "user_id", orderCol: "created_at", limit: 200, columns: ["id", "user_id", "feature", "prompt_tokens", "completion_tokens", "total_tokens", "model", "provider", "latency_ms", "status", "error_message", "created_at", "deleted_at"] },
  { key: "planUsage", table: "plan_usage_events", userCol: "user_id", orderCol: "created_at", limit: 200, columns: ["id", "user_id", "kind", "source", "idempotency_key", "created_at", "credit_id"] },
  { key: "digests", table: "daily_digests", userCol: "user_id", orderCol: "created_at", limit: 60, columns: ["id", "user_id", "digest_date", "status", "created_at", "updated_at", "deleted_at"] },
  { key: "consents", table: "consent_logs", userCol: "user_id", orderCol: "created_at", limit: 50, columns: ["id", "user_id", "session_id", "consent_type", "granted", "policy_version", "ip_address", "user_agent", "metadata", "created_at", "deleted_at"] },
  { key: "errors", table: "error_events", userCol: "user_id", orderCol: "occurred_at", limit: 100, columns: ["id", "occurred_at", "route", "error_message", "stack_hash", "user_id", "count"] },
  { key: "blocked", table: "blocked_users", userCol: "user_id", orderCol: null, limit: 1, single: true, columns: ["user_id", "email", "reason", "blocked_by", "blocked_at"] },
];

export interface Section { status: "ok" | "unavailable"; count: number; rows: Record<string, unknown>[]; error?: string; /** Fields this database does not have, so the page can say so instead of looking empty. */ unavailableColumns?: string[] }

export function redact(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!REDACTED_COLUMNS.includes(k)) out[k] = v;
  return out;
}

/** Column that a Postgres or PostgREST error says does not exist in this environment, or null. */
export function missingColumnFrom(message: string, cols: string[]): string | null {
  const m = /column "?(?:\w+\.)?(\w+)"? does not exist/i.exec(message) || /Could not find the '(\w+)' column/i.exec(message);
  return m && cols.includes(m[1]) ? m[1] : null;
}

async function fetchSection(admin: any, spec: SectionSpec, userId: string): Promise<Section> {
  try {
    // Explicit column lists (no select-star). A column listed from migrations but absent in this database is dropped
    // and the read retried, so schema drift never hides a whole section.
    let cols = (spec.columns && spec.columns.length ? spec.columns : [spec.userCol]).slice();
    const run = async (ordered: boolean) => {
      let q = admin.from(spec.table).select(cols.join(",")).eq(spec.userCol, userId);
      if (ordered && spec.orderCol) q = q.order(spec.orderCol, { ascending: false });
      return q.limit(spec.limit);
    };
    let res = await run(true);
    const dropped: string[] = [];
    for (let i = 0; i < 12 && res.error; i++) {
      const missing = missingColumnFrom(String(res.error.message || ""), cols);
      if (!missing || cols.length <= 1) break;
      dropped.push(missing);
      cols = cols.filter((c) => c !== missing);
      res = await run(true);
    }
    if (res.error && spec.orderCol) res = await run(false); // order column may not exist in this schema
    const unavailableColumns = [...(spec.unavailableColumns ?? []), ...dropped];
    const note = unavailableColumns.length ? { unavailableColumns } : {};
    if (res.error) return { status: "unavailable", count: 0, rows: [], error: String(res.error.message || res.error.code || "query failed").slice(0, 160), ...note };
    const rows = ((res.data as Record<string, unknown>[]) || []).map(redact);
    return { status: "ok", count: rows.length, rows, ...note };
  } catch (e: any) {
    return { status: "unavailable", count: 0, rows: [], error: String(e?.message || "query failed").slice(0, 160) };
  }
}

const JOB_ID_IN_PATH = /[?&]id=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** Job pages the user viewed: page_views paths carrying ?id=<uuid>, joined to jobs for title and company. */
export async function resolveJobViews(admin: any, pageViews: Record<string, unknown>[]) {
  const views = pageViews.map((r) => ({ at: r.created_at as string, path: String(r.path ?? ""), id: JOB_ID_IN_PATH.exec(String(r.path ?? ""))?.[1] ?? null })).filter((v) => v.id);
  const ids = Array.from(new Set(views.map((v) => v.id as string))).slice(0, 200);
  const titles = new Map<string, { title?: string; company?: string }>();
  if (ids.length) {
    try {
      const { data } = await admin.from("jobs").select("id, title, company").in("id", ids);
      for (const j of (data as any[]) || []) titles.set(j.id, { title: j.title, company: j.company });
    } catch { /* titles stay unknown */ }
  }
  return views.map((v) => ({ at: v.at, path: v.path, jobId: v.id, title: titles.get(v.id as string)?.title ?? null, company: titles.get(v.id as string)?.company ?? null }));
}

export interface JourneyStep { at: string; path: string; tab: string; kind: string; detail: string | null; confidence: "certain" | "probable_same_device"; sessionGapMinutes: number | null }

/** First path segment is the "tab": /jobs?id=.. -> jobs, / -> home. */
export function tabOf(path: string): string {
  const seg = path.split("?")[0].split("#")[0].split("/").filter(Boolean)[0];
  return seg ? seg.toLowerCase() : "home";
}

/**
 * Time-ordered journey. "certain" = page views stored with the user's id. "probable_same_device" = anonymous page views
 * (no user id, so before login or before the attribution fix) whose ip_hash AND user_agent equal one of the user's
 * identified views. Probable rows can still belong to someone else on the same network and device type: they are labelled.
 */
export function describeEvent(e: Record<string, unknown>): string | null {
  const p = (e.properties && typeof e.properties === "object" ? e.properties : {}) as Record<string, any>;
  switch (e.event_type) {
    case "feed_impression": return `${p.shownCount ?? (Array.isArray(p.jobIds) ? p.jobIds.length : 0)} jobs shown (${p.source ?? "?"}, page ${p.page ?? "?"}${p.totalCount != null ? `, total ${p.totalCount}` : ""})${p.filters && Object.keys(p.filters).length ? ` filters ${JSON.stringify(p.filters)}` : ""}`;
    case "job_click": return `clicked job ${p.jobId ?? "?"}`;
    case "login": return `signed in${p.provider ? ` via ${p.provider}` : ""}`;
    case "filter_change": return `filters ${JSON.stringify(p.filters ?? {})}`;
    case "search": return `searched "${p.query ?? ""}"`;
    default: return null;
  }
}

export async function buildJourney(admin: any, certainRows: Record<string, unknown>[], eventRows: Record<string, unknown>[] = []): Promise<JourneyStep[]> {
  const steps: Array<Omit<JourneyStep, "sessionGapMinutes">> = [
    ...certainRows.map((r) => ({ at: String(r.created_at), path: String(r.path ?? ""), tab: tabOf(String(r.path ?? "")), kind: "page_view", detail: null, confidence: "certain" as const })),
    ...eventRows.map((r) => ({ at: String(r.created_at), path: String(r.path ?? ""), tab: tabOf(String(r.path ?? "")), kind: String(r.event_type), detail: describeEvent(r), confidence: "certain" as const })),
  ];
  const pairs = new Set<string>();
  const hashes = new Set<string>();
  for (const r of certainRows) if (r.ip_hash) { pairs.add(`${r.ip_hash}|${r.user_agent ?? ""}`); hashes.add(String(r.ip_hash)); }
  if (hashes.size) {
    try {
      const { data } = await admin.from("page_views").select("id, path, ip_hash, user_agent, created_at").is("user_id", null)
        .in("ip_hash", Array.from(hashes).slice(0, 20)).order("created_at", { ascending: false }).limit(1000);
      for (const r of (data as any[]) || []) {
        if (pairs.has(`${r.ip_hash}|${r.user_agent ?? ""}`)) steps.push({ at: String(r.created_at), path: String(r.path ?? ""), tab: tabOf(String(r.path ?? "")), kind: "page_view", detail: null, confidence: "probable_same_device" });
      }
    } catch { /* journey falls back to identified views only */ }
  }
  steps.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  return steps.map((st, i) => ({ ...st, sessionGapMinutes: i === 0 ? null : Math.round((new Date(st.at).getTime() - new Date(steps[i - 1].at).getTime()) / 60000) }));
}

export interface UserDetail {
  user: Record<string, unknown> | null;
  sections: Record<string, Section>;
  /** One line answering "does this account have a resume", across both doors, for the page header. */
  resumePresence: { state: "confirmed" | "unconfirmed" | "none"; source: "candidate_profile" | "onboarding_upload" | null };
  journey: JourneyStep[];
  jobViews: Array<{ at: string; path: string; jobId: string | null; title: string | null; company: string | null }>;
  notStored: string[];
}

export const NOT_STORED = [
  "Jobs shown, logins, filters, searches and job clicks are recorded only from when the user_events migration is applied and the capture code is live, and only for signed-in users who accepted cookies. Earlier history does not exist.",
  "Hidden jobs are not recorded.",
  "Page views before the attribution fix (#1044) are mostly stored without a user id and cannot be assigned to a user.",
  "Resume file contents and tailored resume bodies are not shown here by design (metadata only).",
];

/**
 * Same two-door rule the app uses (src/lib/resume/presenceRules.ts), read off the sections already fetched.
 * Before this, an account whose only resume came from onboarding showed an empty candidate profile and read as
 * "no resume", which is the answer support would have given the user.
 */
export function resolveResumePresence(sections: Record<string, Section>): UserDetail["resumePresence"] {
  const candidate = sections.candidateProfile?.status === "ok" ? sections.candidateProfile.rows[0] : null;
  if (candidate && candidate.confirmed_at) return { state: "confirmed", source: "candidate_profile" };
  const parseRow = sections.onboardingResumeParse?.status === "ok" ? sections.onboardingResumeParse.rows[0] : null;
  const upload = sections.onboardingResume?.status === "ok" ? sections.onboardingResume.rows[0] : null;
  if (parseRow && parseRow.parse_status === "parsed") return { state: "confirmed", source: "onboarding_upload" };
  if (parseRow || upload) return { state: "unconfirmed", source: "onboarding_upload" };
  return { state: "none", source: null };
}

export async function getUserDetail(userId: string, admin: any): Promise<UserDetail> {
  let user: Record<string, unknown> | null = null;
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (!error && data?.user) {
      const u = data.user;
      user = {
        id: u.id, email: u.email ?? null, phone: u.phone ?? null, createdAt: u.created_at ?? null, lastSignInAt: u.last_sign_in_at ?? null,
        emailConfirmedAt: u.email_confirmed_at ?? null, provider: u.app_metadata?.provider ?? null, providers: u.app_metadata?.providers ?? null,
        bannedUntil: u.banned_until ?? null, fullName: u.user_metadata?.full_name ?? u.user_metadata?.name ?? null, isBlockedFlag: Boolean(u.user_metadata?.is_blocked),
      };
    }
  } catch { /* leave null: the page shows "auth record unavailable" */ }
  const results = await Promise.all(SECTION_SPECS.map((s) => fetchSection(admin, s, userId)));
  const sections: Record<string, Section> = {};
  SECTION_SPECS.forEach((s, i) => { sections[s.key] = results[i]; });
  const jobViews = await resolveJobViews(admin, sections.pageViews.rows);
  const journey = await buildJourney(admin, sections.pageViews.rows, sections.userEvents.rows);
  return { user, sections, journey, jobViews, notStored: NOT_STORED, resumePresence: resolveResumePresence(sections) };
}
