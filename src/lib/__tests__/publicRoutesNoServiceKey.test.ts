import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Public unauthenticated routes that only read the public jobs_public view must
// not hold the service-role key.
describe("public read routes use the anon key", () => {
  it("/api/jobs/suggest never references the service-role key", () => {
    const src = readFileSync("src/app/api/jobs/suggest/route.ts", "utf8");
    expect(src).not.toMatch(/SERVICE_ROLE|SUPABASE_SERVICE_KEY/);
    expect(src).toMatch(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });
  it("/api/jobs/skill-suggestions never references the service-role key", () => {
    const src = readFileSync("src/app/api/jobs/skill-suggestions/route.ts", "utf8");
    expect(src).not.toMatch(/SERVICE_ROLE|SUPABASE_SERVICE_KEY/);
    expect(src).toMatch(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });
});
