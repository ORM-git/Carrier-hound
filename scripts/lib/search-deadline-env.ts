/**
 * Script harnesses have no database, so the search handler's own work can outlast the production response ceiling.
 *
 * `/api/jobs/search` is wrapped in one wall-clock deadline (see src/lib/api/responseDeadline.ts); at the production
 * 6,500ms it fires inside these scripts, because a handler with no database behind it takes its time and then gets cut.
 * The script would then assert on the degraded 503 body and call it a shape change - measured on 17 Dec in
 * test-company-logos-and-caps ("Pro list response changed", "Pro single response changed") and in
 * test-country-eligibility-and-currency ("Search response must include appliedEligibility for India user").
 *
 * The fix belongs here rather than in the scripts: a script taught to accept a degraded body stops catching the thing it
 * was written for. The production default is untouched, and the deadline's own cut is covered by its own test
 * (src/app/api/jobs/search/__tests__/responseDeadline.test.ts), which sets the ceiling deliberately low.
 *
 * Import this before anything that imports the search route. One import line per script, one place for the value.
 */
process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS || "120000";
