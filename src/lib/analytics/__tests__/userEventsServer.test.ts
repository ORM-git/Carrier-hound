import { describe, expect, it } from "vitest";
import { cleanBatch, cleanEvent, MAX_EVENTS_PER_REQUEST } from "../userEventsServer";

const J = "11111111-1111-4111-8111-111111111111";

describe("cleanEvent", () => {
  it("rejects unknown types, non-objects and paths that are not site-relative", () => {
    expect(cleanEvent({ type: "drop_table" })).toBeNull();
    expect(cleanEvent(null)).toBeNull();
    expect(cleanEvent({ type: "login", path: "https://evil.example/x" })).toBeNull();
  });
  it("keeps only uuid job ids, caps list sizes, drops junk filter keys", () => {
    const ids = [J, "not-a-uuid", ...Array(150).fill(J)];
    const e = cleanEvent({ type: "feed_impression", path: "/jobs", properties: { source: "recommended", page: 2, pageSize: 20, jobIds: ids, totalCount: 85, filters: { country: "IN", "bad key!": "x", skills: ["a", "b"], nested: { a: 1 } } } })!;
    expect((e.properties.jobIds as string[]).length).toBe(100);
    expect(e.properties.shownCount).toBe(100);
    expect(e.properties.filters).toEqual({ country: "IN", skills: ["a", "b"] });
    expect(e.properties.page).toBe(2);
  });
  it("job_click needs a uuid; search needs text; unknown source becomes 'unknown'", () => {
    expect(cleanEvent({ type: "job_click", properties: { jobId: "x" } })).toBeNull();
    expect(cleanEvent({ type: "job_click", path: "/jobs", properties: { jobId: J, target: "a" } })!.properties).toEqual({ jobId: J, target: "a" });
    expect(cleanEvent({ type: "search", properties: { query: "   " } })).toBeNull();
    expect(cleanEvent({ type: "search", properties: { query: " react " } })!.properties).toEqual({ query: "react" });
    expect(cleanEvent({ type: "feed_impression", properties: { source: "x" } })!.properties.source).toBe("unknown");
  });
  it("never stores a user id from the body and truncates long strings", () => {
    const e = cleanEvent({ type: "login", userId: "attacker", user_id: "attacker", sessionId: "s".repeat(200), properties: { provider: "p".repeat(100), signInAt: "2026-12-02T00:00:00Z" } })!;
    expect(JSON.stringify(e)).not.toContain("attacker");
    expect(e.session_id!.length).toBe(64);
    expect((e.properties.provider as string).length).toBe(40);
  });
  it("batch is capped and invalid items are skipped", () => {
    const events = Array(40).fill({ type: "login", properties: {} });
    expect(cleanBatch({ events }).length).toBe(MAX_EVENTS_PER_REQUEST);
    expect(cleanBatch({ events: [{ type: "bad" }, { type: "login", properties: {} }] }).length).toBe(1);
    expect(cleanBatch("junk")).toEqual([]);
  });
});
