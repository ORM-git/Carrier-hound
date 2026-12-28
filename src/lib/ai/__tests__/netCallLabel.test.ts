/**
 * 28 Dec 2026: a signed-in Free cache hit made ten PostgREST calls and the header could only say `net1..net10`. Five of
 * them could not be attributed to any call site, which is why this exists: the label is derived from the URL the client
 * built, so every call is named whether or not its call site knows about the instrument.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { netCallLabel } from "../serviceHandler";

const label = (u: string | URL | Request) => netCallLabel(u as any);

describe("a net mark names what it measured", () => {
  it("reads the table, the RPC, the auth call and the storage call out of the URL", () => {
    expect(label("https://x.supabase.co/rest/v1/user_preferences?select=roles")).toBe("user_preferences");
    expect(label("https://x.supabase.co/rest/v1/jobs_public?select=id&limit=25")).toBe("jobs_public");
    expect(label("https://x.supabase.co/rest/v1/rpc/jobs_matching_job_function_pill_count")).toBe("rpc-jobs_matching_job_function_pill_count");
    expect(label("https://x.supabase.co/auth/v1/user")).toBe("auth-user");
    expect(label(new URL("https://x.supabase.co/storage/v1/object/cv.pdf"))).toBe("storage-object");
    expect(label(new Request("https://x.supabase.co/rest/v1/candidate_profiles?select=id"))).toBe("candidate_profiles");
  });

  it("names an unknown URL rather than leaving it blank", () => {
    expect(label("https://example.com/whatever")).toBe("other");
  });

  it("returns a header-safe string: the serializer strips everything outside [A-Za-z0-9_.-]", () => {
    for (const u of [
      "https://x.supabase.co/rest/v1/some:table",
      "https://x.supabase.co/rest/v1/rpc/fn?x=1",
      "https://x.supabase.co/auth/v1/",
      "https://example.com/",
    ]) {
      expect(netCallLabel(u as any)).toMatch(/^[A-Za-z0-9_.-]+$/);
    }
  });

  it("the search route emits the label as the mark's description, not a bare duration", () => {
    const src = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(src).toContain("appendServerTiming(res, `net${i + 1}`, Math.round(call.ms), call.label)");
  });
});
