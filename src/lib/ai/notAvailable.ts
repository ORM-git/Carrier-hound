/**
 * AI on the site is not available (owner, 31 Dec 2026: Tailor Resume, Cover Letter and Explain with AI are out).
 *
 * /api/ai, /api/ai/stream and their Netlify copy give this one answer to every caller, before sign-in, plan, database
 * or provider key are read. No import on purpose: a route that takes only this file cannot reach the provider path in
 * serviceHandler.ts. The answer is documented in docs/openapi.yaml.
 */
export const AI_NOT_AVAILABLE_STATUS = 410;
export const AI_NOT_AVAILABLE_BODY = { error: "This feature is not available.", code: "FEATURE_NOT_AVAILABLE" } as const;

export function aiNotAvailableResponse(): Response {
  return new Response(JSON.stringify(AI_NOT_AVAILABLE_BODY), {
    status: AI_NOT_AVAILABLE_STATUS,
    headers: { "Content-Type": "application/json" },
  });
}
