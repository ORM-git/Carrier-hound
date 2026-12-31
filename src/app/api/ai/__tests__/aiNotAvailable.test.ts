// Owner, 31 Dec 2026: Tailor Resume, Cover Letter and Explain with AI are out. Before this, a Pro reader got a 500 that
// named the missing GROQ_API_KEY. Each door gives one documented answer now, and asks nothing: no sign-in, no key.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => { throw new Error("no context"); } }));

import { POST as ai } from "../route";
import { POST as stream } from "../stream/route";
import { handler as netlify } from "../../../../../netlify/functions/ai";

const BODY = { error: "This feature is not available.", code: "FEATURE_NOT_AVAILABLE" };
const OPERATIONS = [["Tailor Resume", "resume_tailor"], ["Cover Letter", "cover_letter"], ["Explain with AI", "job_fit"], ["the old resume read", "resume_extraction"]];
const headers = { "content-type": "application/json", authorization: "Bearer a-pro-reader" };
const request = (operation: string) => new Request("https://example.invalid/api/ai", { method: "POST", headers, body: JSON.stringify({ operation, params: {} }) }) as any;
const post = ai as (req: Request) => Promise<Response>;
const postStream = stream as (req: Request) => Promise<Response>;
const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));

beforeEach(() => {
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubEnv("AI_STREAMING_ENABLED", "1");
  vi.stubEnv("GROQ_API_KEY", "a-key-that-nothing-may-use");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "x");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe.each(OPERATIONS)("%s", (_name, operation) => {
  it("answers 410 at every door and makes no request", async () => {
    for (const door of [post, postStream]) {
      const res = await door(request(operation));
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual(BODY);
    }
    const net: any = await netlify({ httpMethod: "POST", headers, body: JSON.stringify({ operation, params: {} }) });
    expect(net.statusCode).toBe(410);
    expect(JSON.parse(net.body)).toEqual(BODY);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

it("no page or component offers the three, or imports the client that called them", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : files(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
  const offers = [...files("src/app"), ...files("src/components")].filter((path) => {
    const code = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
    return /explain with ai|tailor (my |your )?resume|tailored resume|and tailor applications|cover[ -]letter|lib\/ai\/groq/i.test(code);
  });
  expect(offers).toEqual([]);
});
