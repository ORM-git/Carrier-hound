// Admin: every record the database holds for one user, in one read-only call. Each section is fetched independently and
// fails soft (status "unavailable") so a table that is missing in an environment never breaks the page.
// Heavy or sensitive-body columns (raw resume text, parsed resume JSON, tailored resume bodies) are never returned: the
// admin sees that they exist and when they were created, not their contents.
export const USER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REDACTED_COLUMNS = ["raw_resume_text", "experience_json", "education_json", "tailored_data", "cover_letter_data", "matched_jobs", "storage_path"];

interface SectionSpec { key: string; table: string; userCol: string; orderCol: string | null; limit: number; single?: boolean }

export const SECTION_SPECS: SectionSpec[] = [
  { key: "profile", table: "profiles", userCol: "user_id", orderCol: null, limit: 1, single: true },
  { key: "preferences", table: "user_preferences", userCol: "user_id", orderCol: null, limit: 1, single: true },
  { key: "candidateProfile", table: "candidate_profiles", userCol: "user_id", orderCol: null, limit: 1, single: true },
  { key: "subscription", table: "subscriptions", userCol: "user_id", orderCol: "created_at", limit: 5 },
  { key: "payments", table: "payment_orders", userCol: "user_id", orderCol: "created_at", limit: 100 },
  { key: "addonCredits", table: "user_addon_credits", userCol: "user_id", orderCol: "created_at", limit: 50 },
  { key: "pageViews", table: "page_views", userCol: "user_id", orderCol: "created_at", limit: 500 },
  { key: "funnelEvents", table: "funnel_events", userCol: "user_id", orderCol: "created_at", limit: 200 },
  { key: "applications", table: "applications", userCol: "user_id", orderCol: "created_at", limit: 300 },
  { key: "savedJobs", table: "saved_jobs", userCol: "user_id", orderCol: "created_at", limit: 300 },
  { key: "resumes", table: "resumes", userCol: "user_id", orderCol: "created_at", limit: 50 },
  { key: "onboardingResume", table: "onboarding_resume_uploads", userCol: "user_id", orderCol: "uploaded_at", limit: 5 },
  { key: "tailoredResumes", table: "tailored_resumes", userCol: "user_id", orderCol: "created_at", limit: 100 },
  { key: "aiGenerations", table: "ai_generations", userCol: "user_id", orderCol: "created_at", limit: 200 },
  { key: "planUsage", table: "plan_usage_events", userCol: "user_id", orderCol: "created_at", limit: 200 },
  { key: "digests", table: "daily_digests", userCol: "user_id", orderCol: "created_at", limit: 60 },
  { key: "consents", table: "consent_logs", userCol: "user_id", orderCol: "created_at", limit: 50 },
  { key: "errors", table: "error_events", userCol: "user_id", orderCol: "occurred_at", limit: 100 },
  { key: "blocked", table: "blocked_users", userCol: "user_id", orderCol: null, limit: 1, single: true },
];

export interface Section { status: "ok" | "unavailable"; count: number; rows: Record<string, unknown>[]; error?: string }

export function redact(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!REDACTED_COLUMNS.includes(k)) out[k] = v;
  if ("raw_resume_text" in row) out.raw_resume_text_chars = typeof row.raw_resume_text === "string" ? row.raw_resume_text.length : null;
  return out;
}

async function fetchSection(admin: any, spec: SectionSpec, userId: string): Promise<Section> {
  try {
    const run = async (ordered: boolean) => {
      let q = admin.from(spec.table).select("*").eq(spec.userCol, userId);
      if (ordered && spec.orderCol) q = q.order(spec.orderCol, { ascending: false });
      return q.limit(spec.limit);
    };
    let res = await run(true);
    if (res.error && spec.orderCol) res = await run(false); // order column may not exist in this schema
    if (res.error) return { status: "unavailable", count: 0, rows: [], error: String(res.error.message || res.error.code || "query failed").slice(0, 160) };
    const rows = ((res.data as Record<string, unknown>[]) || []).map(redact);
    return { status: "ok", count: rows.length, rows };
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

export interface JourneyStep { at: string; path: string; tab: string; confidence: "certain" | "probable_same_device"; sessionGapMinutes: number | null }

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
export async function buildJourney(admin: any, certainRows: Record<string, unknown>[]): Promise<JourneyStep[]> {
  const steps: Array<Omit<JourneyStep, "sessionGapMinutes">> = certainRows.map((r) => ({ at: String(r.created_at), path: String(r.path ?? ""), tab: tabOf(String(r.path ?? "")), confidence: "certain" as const }));
  const pairs = new Set<string>();
  const hashes = new Set<string>();
  for (const r of certainRows) if (r.ip_hash) { pairs.add(`${r.ip_hash}|${r.user_agent ?? ""}`); hashes.add(String(r.ip_hash)); }
  if (hashes.size) {
    try {
      const { data } = await admin.from("page_views").select("id, path, ip_hash, user_agent, created_at").is("user_id", null)
        .in("ip_hash", Array.from(hashes).slice(0, 20)).order("created_at", { ascending: false }).limit(1000);
      for (const r of (data as any[]) || []) {
        if (pairs.has(`${r.ip_hash}|${r.user_agent ?? ""}`)) steps.push({ at: String(r.created_at), path: String(r.path ?? ""), tab: tabOf(String(r.path ?? "")), confidence: "probable_same_device" });
      }
    } catch { /* journey falls back to identified views only */ }
  }
  steps.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  return steps.map((st, i) => ({ ...st, sessionGapMinutes: i === 0 ? null : Math.round((new Date(st.at).getTime() - new Date(steps[i - 1].at).getTime()) / 60000) }));
}

export interface UserDetail {
  user: Record<string, unknown> | null;
  sections: Record<string, Section>;
  journey: JourneyStep[];
  jobViews: Array<{ at: string; path: string; jobId: string | null; title: string | null; company: string | null }>;
  notStored: string[];
}

export const NOT_STORED = [
  "Jobs shown per page (impressions): not recorded anywhere. Only job pages opened (?id=) are known.",
  "Individual sign-ins: only the latest sign-in time is stored by auth.",
  "Searches and filter-bar choices: no table stores them.",
  "Hidden jobs and job-card clicks: no table stores them.",
  "Page views before the attribution fix (#1044) are mostly stored without a user id and cannot be assigned to a user.",
  "Resume file contents and tailored resume bodies are not shown here by design (metadata only).",
];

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
  const journey = await buildJourney(admin, sections.pageViews.rows);
  return { user, sections, journey, jobViews, notStored: NOT_STORED };
}
