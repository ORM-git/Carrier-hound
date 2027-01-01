// The AI routes find GROQ_API_KEY in the Cloudflare request env, and say so by name when no source holds it.
//
// Both routes hand getRequestContext().env to executeAiCore, which reads the key through getRuntimeEnv: the request env
// first, then process.env. These cells hold the whole path, from POST to the header sent to the provider, so a read that
// goes back to process.env alone fails here rather than in production.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CF_CONTEXT = Symbol.for("__cloudflare-request-context__");
const g = globalThis as any;

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => (globalThis as any)[Symbol.for("__cloudflare-request-context__")],
}));

vi.mock("@supabase/supabase-js", () => {
  const rows: Record<string, unknown> = {
    subscriptions: { status: "active", plan_id: "monthly", current_period_end: null, grace_period_end: null },
  };
  const table = (name: string) => {
    const answer = { data: rows[name] ?? null, error: null };
    const chain: any = { maybeSingle: async () => answer, then: (done: any) => Promise.resolve(answer).then(done) };
    for (const step of ["select", "eq", "order", "limit", "insert", "update"]) chain[step] = () => chain;
    return chain;
  };
  const rpcAnswers: Record<string, unknown> = {
    check_rate_limit: [{ allowed: true, current_count: 1, retry_after: 0 }],
    ai_global_budget_reserve: [{ allowed: true, remaining: 1_500_000 }],
    ai_concurrency_acquire: true,
  };
  return {
    createClient: () => ({
      auth: { getUser: async () => ({ data: { user: { id: "user-1", email: "reader@example.com" } }, error: null }) },
      from: table,
      rpc: async (fn: string) => ({ data: rpcAnswers[fn] ?? null, error: null }),
    }),
  };
});

import { POST as postAi } from "../route";
import { POST as postAiStream } from "../stream/route";

const SUPABASE = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "made-up-service-key",
};
const FIT = { score: 65, matchedSkills: ["SQL"], missingSkills: ["Tableau"], summary: "Has SQL, not Tableau." };
const MISSING = { error: "Missing required environment variable: GROQ_API_KEY", missingVariable: "GROQ_API_KEY" };

let provider: any;

const pagesEnv = (env: Record<string, string>) => {
  g[CF_CONTEXT] = { env: { ...SUPABASE, ...env } };
};

const signedInPost = (path: string) =>
  new Request(`https://example.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer made-up-session" },
    body: JSON.stringify({
      operation: "job_fit",
      params: { candidate: { headline: "Analyst", skills: ["SQL"] }, job: { title: "Data Analyst", description: "SQL, Tableau" } },
    }),
  });

const sentKey = () => provider.mock.calls[0]?.[1]?.headers?.Authorization;

beforeEach(() => {
  for (const name of ["GROQ_API_KEY", "AI_PROVIDER_KEY", "GROQ_KEY"]) vi.stubEnv(name, "");
  provider = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(FIT) } }] })));
  vi.stubGlobal("fetch", provider);
});

afterEach(() => {
  delete g[CF_CONTEXT];
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/ai", () => {
  it("answers 200 with the model's response when only the Pages env holds the key", async () => {
    pagesEnv({ GROQ_API_KEY: "made-up-pages-key" });
    const res = await postAi(signedInPost("/api/ai"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, operation: "job_fit", result: FIT });
    expect(sentKey()).toBe("Bearer made-up-pages-key");
  });

  it("uses the Pages env before process.env when both hold a key", async () => {
    pagesEnv({ GROQ_API_KEY: "made-up-pages-key" });
    vi.stubEnv("GROQ_API_KEY", "made-up-process-key");
    expect((await postAi(signedInPost("/api/ai"))).status).toBe(200);
    expect(sentKey()).toBe("Bearer made-up-pages-key");
  });

  it("falls back to process.env when the Pages env has no key", async () => {
    pagesEnv({});
    vi.stubEnv("GROQ_API_KEY", "made-up-process-key");
    expect((await postAi(signedInPost("/api/ai"))).status).toBe(200);
    expect(sentKey()).toBe("Bearer made-up-process-key");
  });

  it("answers 500 naming GROQ_API_KEY when neither holds it, and never calls the provider", async () => {
    pagesEnv({});
    const res = await postAi(signedInPost("/api/ai"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(MISSING);
    expect(provider).not.toHaveBeenCalled();
  });
});

describe("POST /api/ai/stream", () => {
  it("streams the model's response when only the Pages env holds the key", async () => {
    pagesEnv({ AI_STREAMING_ENABLED: "1", GROQ_API_KEY: "made-up-pages-key" });
    const res = await postAiStream(signedInPost("/api/ai/stream"));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("event: done");
    expect(sentKey()).toBe("Bearer made-up-pages-key");
  });

  it("answers the same 500 when neither holds it", async () => {
    pagesEnv({ AI_STREAMING_ENABLED: "1" });
    const res = await postAiStream(signedInPost("/api/ai/stream"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(MISSING);
    expect(provider).not.toHaveBeenCalled();
  });
});
