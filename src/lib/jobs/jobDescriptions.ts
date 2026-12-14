/**
 * The posting body, from the two places it lives.
 *
 * jobs.description is empty for almost every row - measured 14 Dec on the 600 newest active rows: 60 of 60 sampled had
 * nothing in it, while every one of them had the full text in job_descriptions.description_text. The pro route has
 * always hydrated the real text; the search route reads the dead column, which is why a Pro reader searching sees a
 * blank posting and why the score for the same job differs between the two routes.
 *
 * Moved here from src/app/api/jobs/pro/route.ts unchanged, so both routes can read one source. Pure move: same
 * signatures, same behaviour, no tidying.
 */

/** Prefer the row's own description when it has one, otherwise the stored text. */
export function resolveDescription(jobDescription: any, descriptionText: any): string {
  if (typeof jobDescription === "string" && jobDescription.trim().length > 0) {
    return jobDescription;
  }
  if (typeof descriptionText === "string" && descriptionText.trim().length > 0) {
    return descriptionText;
  }
  return "";
}

/** One read of job_descriptions for the ids in hand. Empty map on any error: a missing description is not a 500. */
export async function loadJobDescriptionsMap(supabaseAdmin: any, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const validIds = Array.from(new Set(ids.filter(Boolean)));
  if (validIds.length === 0) return map;

  try {
    const { data: descRows } = await (supabaseAdmin as any)
      .from("job_descriptions")
      .select("job_id, description_text")
      .in("job_id", validIds);

    if (Array.isArray(descRows)) {
      for (const row of descRows) {
        if (row?.job_id && typeof row.description_text === "string") {
          map.set(row.job_id, row.description_text);
        }
      }
    }
  } catch {}

  return map;
}
