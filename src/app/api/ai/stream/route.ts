import { aiNotAvailableResponse } from "@/lib/ai/notAvailable";

export const runtime = "edge";

/** /api/ai/stream: Tailor Resume, Cover Letter and Explain with AI are removed. See src/lib/ai/notAvailable.ts. */
export async function POST() {
  return aiNotAvailableResponse();
}
