import { NextResponse } from "next/server";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import { createClient } from "@supabase/supabase-js";
import { getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit } from "@/lib/api/sharedRateLimit";
import { createLogger } from "@/lib/observability/logger";

const baseLog = createLogger({ context: { route: "/api/jobs/skill-suggestions" } });

export const runtime = "edge";

/**
 * GET /api/jobs/skill-suggestions
 *
 * Public, read-only list of the most common skills that jobs actually list, spelled the way jobs.skills stores
 * them (the excluded-skills filter and preferred-skills ranking compare exact keys, so a suggestion matches).
 * Reads the precomputed public.skill_suggestions table (skill, job_count); it never scans jobs. Names and counts
 * only, no job data, so it uses the anon key like /api/jobs/suggest. Until the table exists (owner SQL) or when
 * the read fails, it returns an empty list and the field simply shows no suggestions.
 */
const MAX_SKILLS_RETURNED = 300; // chosen default: one small payload, filtered by prefix in the browser
const RATE_LIMIT = { maxRequests: 30, windowSeconds: 60 };
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

function emptyList(status = 200) {
  return NextResponse.json({ skills: [] as string[] }, { status, headers: { "Cache-Control": "public, max-age=60" } });
}

async function getHandler(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const clientIp = getClientIpFromRequest(req);
  const limit = await checkSharedRateLimit(
    `skill-suggestions:ip:${clientIp}`,
    RATE_LIMIT.maxRequests,
    RATE_LIMIT.windowSeconds,
    () => checkRateLimit(clientIp, rateLimitStore, RATE_LIMIT.maxRequests, RATE_LIMIT.windowSeconds * 1000),
  );
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded. Please try again shortly.", retryAfter: limit.retryAfter },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter), "Cache-Control": "no-store" } },
    );
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return emptyList();

  try {
    const supabase = createClient(url, anonKey, { auth: { persistSession: false } });
    const { data, error } = await supabase
      .from("skill_suggestions")
      .select("skill")
      .order("job_count", { ascending: false })
      .limit(MAX_SKILLS_RETURNED);
    if (error) {
      log.warn("skill_suggestions read failed", { error: error.message });
      return emptyList();
    }
    const skills: string[] = [];
    const seen = new Set<string>();
    for (const row of data || []) {
      const s = typeof row.skill === "string" ? row.skill.trim() : "";
      if (!s || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      skills.push(s);
    }
    return NextResponse.json(
      { skills },
      { status: 200, headers: { "Cache-Control": `public, max-age=${skills.length ? 3600 : 60}` } },
    );
  } catch (err: any) {
    log.warn("unexpected failure", { error: err?.message || String(err) });
    return emptyList();
  }
}

export async function GET(req: Request) {
  return measureRouteBudget("/api/jobs/skill-suggestions", () => getHandler(req));
}
