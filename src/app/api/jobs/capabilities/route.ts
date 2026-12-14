import { NextResponse } from "next/server";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { savedFeedConstraintsEnforcedFor } from "@/lib/preferences/feedConstraints";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { probeIndustryColumns, probeRequiredYearsColumns, probeWorkAuthRequirementsColumn } from "@/lib/jobs/yearsReadiness";
import { computeAdvancedCapabilities } from "@/lib/preferences/advancedFilters";
import { COUNTRY_EQUALITY_FLAG, countryEqualityOnly } from "@/lib/countries";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

// What the server can apply to the feed right now. Booleans only: no env values, no account data.
export async function GET() {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}
  const enforced = savedFeedConstraintsEnforcedFor(cfEnv);
  const hasServiceKey = Boolean(getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) || getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv));
  let requiredYearsQueryable = false;
  let workAuthRequirementsQueryable = false;
  // The industry axis's own columns: the flag says the owner wants it, this says the schema can serve it. Without it
  // the drawer offered an Industry checkbox whose save was dropped and whose param answered 503 (14 Dec).
  let industryQueryable = false;
  if (enforced && hasServiceKey) {
    // Parallel: sequential probes could take their sum, each up to its own probe timeout, on one request.
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    try {
      [requiredYearsQueryable, workAuthRequirementsQueryable, industryQueryable] = await Promise.all([
        probeRequiredYearsColumns(admin).catch(() => false),
        probeWorkAuthRequirementsColumn(admin).catch(() => false),
        probeIndustryColumns(admin).catch(() => false),
      ]);
    } catch {
      requiredYearsQueryable = false;
      workAuthRequirementsQueryable = false;
      industryQueryable = false;
    }
  }
  const caps = computeAdvancedCapabilities({
    enforced,
    hasServiceKey,
    excludedSkillsRpcFlag: getRuntimeEnv("CM_EXCLUDED_SKILLS_RPC", cfEnv),
    preferredSkillsRankingFlag: getRuntimeEnv("CM_PREFERRED_SKILLS_RANKING", cfEnv),
    industryFilterRpcFlag: getRuntimeEnv("CM_INDUSTRY_FILTER_RPC", cfEnv),
    companyTypeFilterRpcFlag: getRuntimeEnv("CM_COMPANY_TYPE_FILTER_RPC", cfEnv),
    industryQueryable,
    requiredYearsQueryable,
    preferenceExclusionsFlag: getRuntimeEnv("PREFERENCE_EXCLUSIONS_ENABLED", cfEnv),
    workAuthExclusionsFlag: getRuntimeEnv("CM_WORK_AUTH_EXCLUSIONS", cfEnv),
    workAuthRequirementsQueryable,
    // The same reader the route's own country clause uses, from the same env: one answer, published.
    countryEquality: countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) }),
  });
  return NextResponse.json(caps, { headers: { "Cache-Control": "no-store" } });
}
