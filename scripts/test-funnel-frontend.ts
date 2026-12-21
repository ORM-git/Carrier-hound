/**
 * Row test: funnel frontend emitters (Funnel Tracking row, frontend half).
 * Static checks: allowlist parity across emitter / route / migration,
 * consent gating, fail-open, and the six wiring points.
 * Run: npx tsx scripts/test-funnel-frontend.ts
 */
import * as fs from "fs";
import * as path from "path";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const emitter = fs.readFileSync("src/lib/analytics/funnel.ts", "utf8");
const route = fs.readFileSync("src/app/api/track/route.ts", "utf8");

// The stages come from the emitter's own list, not from a copy of it. A hardcoded copy here passes while the emitter
// carries a seventh stage nobody checked - which is what happened on 21 Dec, when onboarding_resume_upload was added
// to the emitter and the route and this file went on checking six names.
const listBlock = emitter.match(/export const FUNNEL_EVENTS = \[([\s\S]*?)\] as const;/);
if (!listBlock) {
  console.log("FAIL the emitter's FUNNEL_EVENTS list could not be read");
  process.exit(1);
}
const STAGES = [...listBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

// The constraint is pinned by the newest migration that redefines it, not by the table's original one: a later
// migration widens the CHECK by dropping and re-adding it, so the original file stops being the authority.
const MIGRATIONS_DIR = "supabase/migrations";
const funnelMigrations = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql") && /funnel_events/.test(f))
  .sort();
const migrationFile = funnelMigrations[funnelMigrations.length - 1];
const migration = fs.readFileSync(path.join(MIGRATIONS_DIR, migrationFile), "utf8");
check("the stage list is read from the emitter, not hardcoded", STAGES.length >= 6);
check(`the constraint is read from ${migrationFile}, which defines it`, migration.includes("funnel_events_event_check"));

// 1. allowlist parity: every stage present in all three artifacts
for (const s of STAGES) {
  check(`emitter allowlists ${s}`, emitter.includes(`"${s}"`));
  check(`route allowlists ${s}`, route.includes(`"${s}"`));
  check(`migration CHECK allowlists ${s}`, migration.includes(`'${s}'`));
}

// 2. consent gating (same key as PageViewTracker / UTM capture)
check("emitter gates through the shared readCookieConsent reader", emitter.includes("readCookieConsent") && emitter.includes("hasAnalyticsConsent"));
function readFileSafe(p: string): string {
  return fs.readFileSync(path.resolve(p), "utf8");
}
const consentReader = readFileSafe("src/lib/analytics/cookieConsent.ts");
check("shared reader gates on COOKIE_CONSENT_KEY via readVersioned", consentReader.includes("COOKIE_CONSENT_KEY") && consentReader.includes("readVersioned"));
check("no-consent -> no fetch (gate precedes fetch)", emitter.indexOf("hasAnalyticsConsent()") < emitter.indexOf('fetch("/api/track"'));

// 3. fail-open contract
check("fetch failure swallowed", emitter.includes('.catch(() =>'));
check("server-side no-op (reader chain guards window)", readFileSafe("src/lib/storage/versioned.ts").includes('typeof window === "undefined"'));

// 4. posts to the existing funnel branch of /api/track
check("posts eventType funnel to /api/track", emitter.includes('eventType: "funnel"') && emitter.includes('"/api/track"'));

// 5. wiring points
const signup = fs.readFileSync("src/app/signup/page.tsx", "utf8");
check("signup_started on email submit", signup.includes('trackFunnelEvent("signup_started", { path: "/signup" })'));
check("signup_started on Google signup", signup.includes('method: "google"'));

const callback = fs.readFileSync("src/app/auth/callback/page.tsx", "utf8");
check("signup_completed on fresh SIGNED_IN only", callback.includes('event === "SIGNED_IN"') && callback.includes('trackFunnelEvent("signup_completed"'));

const onboarding = fs.readFileSync("src/app/onboarding/page.tsx", "utf8");
check("onboarding_started on mount", onboarding.includes('trackFunnelEvent("onboarding_started", { path: "/onboarding" })'));
check("onboarding_completed after preferences persist", onboarding.includes('trackFunnelEvent("onboarding_completed", { path: "/onboarding" })'));

const jobs = fs.readFileSync("src/app/jobs/page.tsx", "utf8");
check("apply_started on Apply click", jobs.includes('trackFunnelEvent("apply_started", { path: "/jobs" })'));
const completedCount = (jobs.match(/trackFunnelEvent\("apply_completed"/g) || []).length;
check("apply_completed on both mark-applied paths", completedCount === 2);

// 5b. the resume upload's result reaches both sinks, on the same guard, with a coarse reason on failure.
// An emit that only fires on success is a step that looks like it never fails, and a failure emit carrying the
// server's sentence can store the reader's own filename in an analytics row.
const step2 = fs.readFileSync("src/components/onboarding/OnboardingStep2.tsx", "utf8");
const resumeEmits = [...step2.matchAll(/if \(reported\) \{\s*trackFunnelEvent\("onboarding_resume_upload",([\s\S]*?)\}\);/g)].map(
  (m) => m[1]
);
check("the resume upload emits on success and on failure", resumeEmits.length === 2);
check(
  "the success emit carries surface and parsed_ok",
  resumeEmits.some((b) => b.includes('surface: "onboarding"') && b.includes("parsed_ok: Boolean(finalParse)"))
);
check(
  "the failure emit carries surface, parsed_ok false, and a coarse reason",
  resumeEmits.some(
    (b) => b.includes('surface: "onboarding"') && b.includes("parsed_ok: false") && b.includes("/empty/i.test(")
  )
);
check(
  "no emit stores the server's message",
  resumeEmits.every((b) => !/reason:\s*(message|reason)\b/.test(b) && !b.includes("message:"))
);
check("every resume-upload emit is gated on reported", !/trackFunnelEvent\("onboarding_resume_upload"/.test(
  step2.replace(/if \(reported\) \{\s*trackFunnelEvent\("onboarding_resume_upload"/g, "GATED")
));

// 6. no user-facing copy changed by the wiring (toasts/buttons untouched)
check("no toast copy touched", jobs.includes('Marked "${job.title}" as applied! Added to Tracker.') && jobs.includes('Moved to Tracker Applied tab.'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
