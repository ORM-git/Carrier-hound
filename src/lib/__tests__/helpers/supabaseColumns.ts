/**
 * Column knowledge for the tables whose readers are faked in unit tests.
 *
 * Why this exists (20 Dec): syncParsedResumeFactsAtCommit selected `updated_at` from
 * public.onboarding_resume_profiles, a table that has never had that column - it carries `parsed_at`. PostgREST
 * answered 42703 on every call, the function returned "skipped-no-parse", and a resume parsed at onboarding never
 * reached /profile. Every cell in that suite stayed green, because the fake client answered any `.select()` with
 * data: a fake that cannot fail is the same disease as a cell that cannot fail. This module is the column list a
 * fake can check itself against, so the next reader of these tables meets the guard instead of a green suite.
 *
 * The sets are transcribed from the migrations that create the tables (the only ones that alter them), not from the
 * generated schema dump, so a rename in a migration shows up here as a red cell rather than as a silent 42703 in
 * production:
 *   onboarding_resume_uploads  - supabase/migrations/20261118_onboarding_resume_uploads.sql
 *   onboarding_resume_profiles - supabase/migrations/20261119_onboarding_resume_profiles.sql
 *   candidate_profiles         - supabase/migrations/20261101... (base) + the defensive ADD COLUMN block in
 *                                supabase/schema.generated.sql (location, confirmed_at, experience_json, ...)
 */

export const TABLE_COLUMNS: Record<string, readonly string[]> = {
  onboarding_resume_uploads: ["user_id", "storage_path", "file_name", "mime_type", "size_bytes", "uploaded_at"],
  onboarding_resume_profiles: [
    "user_id",
    "source_storage_path",
    "parse_status",
    "parse_source",
    "failure_reason",
    "profile",
    "parsed_at",
  ],
  candidate_profiles: [
    "user_id",
    "name",
    "email",
    "phone",
    "headline",
    "summary",
    "skills",
    "experience_json",
    "education_json",
    "certifications",
    "raw_resume_text",
    "confirmed_at",
    "created_at",
    "updated_at",
    "location",
  ],
};

/** The columns a `.select("a, b")` argument names. Embedded resources and casts are skipped; `*` is allowed. */
export function columnsInSelect(select: string): string[] {
  return String(select || "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== "*")
    .filter((part) => !part.includes("(") && !part.includes(":"))
    .map((part) => part.split(/\s+/)[0]);
}

/**
 * The error PostgREST would answer with when a select names a column the table does not have, or null when every
 * column is real. An unknown table is not this guard's business: it answers null and the test's own fixture decides.
 */
export function selectColumnsError(table: string, select: string): { code: string; message: string } | null {
  const known = TABLE_COLUMNS[table];
  if (!known) return null;
  const unknown = columnsInSelect(select).filter((column) => !known.includes(column));
  if (unknown.length === 0) return null;
  return {
    code: "42703",
    message: `column ${table}.${unknown[0]} does not exist`,
  };
}
