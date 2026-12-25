import { NextResponse } from "next/server";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { savedFeedConstraintsEnforcedFor } from "@/lib/preferences/feedConstraints";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { probeRequiredYearsColumns, probeWorkAuthRequirementsColumn } from "@/lib/jobs/yearsReadiness";
import { computeAdvancedCapabilities } from "@/lib/preferences/advancedFilters";
import { COUNTRY_EQUALITY_FLAG, countryEqualityOnly } from "@/lib/countries";
import { serverTimingHeaders, startTiming } from "@/lib/observability/serverTiming";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

// What the server can apply to the feed right now. Booleans only: no env values, no account data.
export async function GET() {
  // `app` is the whole handler and `db` the two live column probes inside it (15 Dec).
  const total = startTiming();
  const dbTimer = startTiming();
  let dbMs = 0;
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}
  const enforced = savedFeedConstraintsEnforcedFor(cfEnv);
  const hasServiceKey = Boolean(getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) || getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv));
  let requiredYearsQueryable = false;
  let workAuthRequirementsQueryable = false;
  if (enforced && hasServiceKey) {
    // Parallel: two sequential probes could take 2 x probe timeout on one request.
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    try {
      [requiredYearsQueryable, workAuthRequirementsQueryable] = await Promise.all([
        probeRequiredYearsColumns(admin).catch(() => false),
        probeWorkAuthRequirementsColumn(admin).catch(() => false),
      ]);
    } catch {
      requiredYearsQueryable = false;
      workAuthRequirementsQueryable = false;
    }
    dbMs = dbTimer();
  }
  const caps = computeAdvancedCapabilities({
    enforced,
    hasServiceKey,
    // The search route applies excluded skills in memory, behind its own variable - so the drawer is told the truth
    // about the filter it is offering, not about a database function that route never calls (25 Dec 2026).
    // The field name is a leftover: the value is CM_EXCLUDED_SKILLS_KEYS, not the RPC's readiness flag. A grep for
    // the variable name will not find this call, which is why the comment is here (25 Dec 2026).
    excludedSkillsRpcFlag: getRuntimeEnv("CM_EXCLUDED_SKILLS_KEYS", cfEnv),
    preferredSkillsRankingFlag: getRuntimeEnv("CM_PREFERRED_SKILLS_RANKING", cfEnv),
    industryFilterRpcFlag: getRuntimeEnv("CM_INDUSTRY_FILTER_RPC", cfEnv),
    companyTypeFilterRpcFlag: getRuntimeEnv("CM_COMPANY_TYPE_FILTER_RPC", cfEnv),
    requiredYearsQueryable,
    preferenceExclusionsFlag: getRuntimeEnv("PREFERENCE_EXCLUSIONS_ENABLED", cfEnv),
    workAuthExclusionsFlag: getRuntimeEnv("CM_WORK_AUTH_EXCLUSIONS", cfEnv),
    workAuthRequirementsQueryable,
    // The same reader the route's own country clause uses, from the same env: one answer, published.
    countryEquality: countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) }),
  });
  return NextResponse.json(caps, {
    headers: serverTimingHeaders({ app: total(), db: dbMs }, { "Cache-Control": "no-store" }),
  });
}
