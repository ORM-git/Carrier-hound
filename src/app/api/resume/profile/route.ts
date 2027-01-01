// POST /api/resume/profile
//
// Owner report 11 Dec: a signed-in user uploaded a resume, the browser upsert to candidate_profiles failed, the
// client caught it with a console.warn, and the page went back to "Add your resume" with the file already in
// storage. Nothing on screen said the save had failed.
//
// This route is the only write path for a confirmed profile (31 Dec 2026): the browser no longer writes the table, and
// migration 20261231c takes away its right to. It re-reads the session from the bearer token, so the row's owner is
// always the verified user and never a client-supplied id, it refuses an account with no plan, and it writes with the
// service role - a policy or a column the deployed schema does not carry can no longer turn a save into silence.
// It only ever writes the columns the profile itself owns.
import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { evaluatePaidGate } from "@/lib/auth/paidOnboardingGate";
import { upsertCandidateProfileRow } from "@/lib/resume/serverProfileWrite";
import { educationForStorage, skillsForStorage } from "@/lib/onboarding/resumeProfile";
import { placeName } from "@/lib/geo/placeName";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

export const runtime = "edge";

const COLUMNS = [
  "user_id",
  "name",
  "email",
  "phone",
  "location",
  "headline",
  "summary",
  "skills",
  "experience_json",
  "education_json",
  "certifications",
  "raw_resume_text",
  "confirmed_at",
  "updated_at",
] as const;

function getSupabaseAdmin() {
  const supabaseUrl =
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") ||
    readRuntimeEnv("SUPABASE_URL") ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") || readRuntimeEnv("SUPABASE_SERVICE_KEY");

  if (!supabaseUrl || !serviceKey) {
    throw new Error(emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "API /resume/profile")?.error ?? "Missing Supabase service role configuration");
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

async function handlePost(req: Request) {
  try {
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Missing or invalid authorization token" }, { status: 401 });
    }
    const token = authHeader.replace("Bearer ", "").trim();
    if (!token) {
      return NextResponse.json({ error: "Missing or invalid authorization token" }, { status: 401 });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) {
      return NextResponse.json({ error: "Invalid user session token" }, { status: 401 });
    }

    // Saving a resume needs a plan, not only a session (owner's side, 31 Dec 2026). A plan that could not be read is not
    // a Free verdict: the reader is asked to try again, and nothing is written.
    const plan = await evaluatePaidGate(supabaseAdmin, user.id);
    if (plan === "unpaid") {
      return NextResponse.json({ error: "Pro plan required", code: "PRO_REQUIRED" }, { status: 403 });
    }
    if (plan !== "paid") {
      return NextResponse.json(
        { error: "We could not check your plan just now. Please try again.", code: "PLAN_CHECK_UNAVAILABLE" },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => null);
    const profile = body?.profile;
    if (!profile || typeof profile !== "object") {
      return NextResponse.json({ error: "Missing profile payload" }, { status: 400 });
    }

    // The owner is the verified session, never the body: a client cannot write another user's row.
    const row: Record<string, unknown> = { user_id: user.id };
    for (const column of COLUMNS) {
      if (column === "user_id") continue;
      if (profile[column] !== undefined) row[column] = profile[column];
    }
    // A skills list is cleaned before it is written: this door feeds the ranker through profileFromCandidateRow,
    // which trims and dedupes but does not clean, so anything stored here is scored as stored.
    if (row.skills !== undefined) row.skills = skillsForStorage(row.skills);
    // Education is cleaned the same way (divergence cell, 20 Dec): this door stored placeholder degrees and free-text
    // years as given, while the onboarding parse stored the cleaned shape.
    if (row.education_json !== undefined) row.education_json = educationForStorage(row.education_json);
    // The location is checked the same way (row 34, 20 Dec): the client save applies this rule, and without it here
    // the same reader got a different stored location depending on which surface saved their profile - "Python, SQL"
    // survived this door and was then shown on /profile. A value that names no place leaves the column alone.
    if (row.location !== undefined) {
      const place = placeName(row.location);
      if (place) row.location = place;
      else delete row.location;
    }
    if (!row.confirmed_at) row.confirmed_at = new Date().toISOString();
    if (!row.updated_at) row.updated_at = new Date().toISOString();
    if (!row.email) row.email = user.email ?? null;

    // The owner is the verified session, passed to the write path rather than trusted to the row: the helper
    // discards any user_id the row carries, so a body-supplied one cannot reach the write.
    let { error } = await upsertCandidateProfileRow(supabaseAdmin, user.id, row);

    // Deployed schema may predate the location column; drop it and retry once rather than fail the save.
    if (error && (error.message?.includes("location") || error.code === "42703")) {
      delete row.location;
      const retry = await upsertCandidateProfileRow(supabaseAdmin, user.id, row);
      error = retry.error;
    }

    if (error) {
      return NextResponse.json(
        { error: `Your resume could not be saved: ${error.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: `Your resume could not be saved: ${err?.message || "unknown error"}` },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  // A private write of the caller's own profile must never be stored by any cache.
  const res = await handlePost(req);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
