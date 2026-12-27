/**
 * The one response shape every platform pause uses, so a paused surface looks the same everywhere.
 * 503 with a short, honest message and a Retry-After, never cached.
 */
import { NextResponse } from "next/server";

export const PLATFORM_PAUSE_RETRY_AFTER_SECONDS = 120;

export const PLATFORM_PAUSE_MESSAGES: Record<string, string> = {
  PLATFORM_JOBS_API_PAUSED: "Job search is paused for a short maintenance window. Please try again in a few minutes.",
  PLATFORM_SIGNUPS_PAUSED: "New signups are paused for a short maintenance window. Please try again in a few minutes.",
  PLATFORM_ONBOARDING_PAUSED: "Onboarding is paused for a short maintenance window. Please try again in a few minutes.",
};

export function platformPausedResponse(flag: string) {
  const message = PLATFORM_PAUSE_MESSAGES[flag] ?? "This is paused for a short maintenance window. Please try again in a few minutes.";
  return NextResponse.json(
    { error: { code: "platform_paused", status: 503, message } },
    { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": String(PLATFORM_PAUSE_RETRY_AFTER_SECONDS) } },
  );
}
