import { buildCorsHeaders, handleCorsPreflight } from "./_cors";
import { AI_NOT_AVAILABLE_BODY, AI_NOT_AVAILABLE_STATUS } from "../../src/lib/ai/notAvailable";

const CORS_OPTIONS = {
  allowedMethods: "POST, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

/** Netlify copy of /api/ai: the same "not available" answer, with the CORS and method rules it had. */
export async function handler(event: any) {
  const preflight = handleCorsPreflight(event, CORS_OPTIONS);
  if (preflight) return preflight;

  const headers = {
    "Content-Type": "application/json",
    ...buildCorsHeaders(event, CORS_OPTIONS),
  };
  if (!event || event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  }
  return { statusCode: AI_NOT_AVAILABLE_STATUS, headers, body: JSON.stringify(AI_NOT_AVAILABLE_BODY) };
}
