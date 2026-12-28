import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupExitCode, runJobCleanup } from "../../../scripts/cleanup";

/**
 * Row 327: a stage that did not produce a number must not print one. On run 51152484912 the expiry read timed out and
 * then lost its count field, and both printed "Expiry read: 0 candidate row(s) over 0 page(s)" while the backlog was
 * 438,695. Each cell reads what the run printed, because the printed 0 is what was taken for an answer.
 */

type Answer = { data: unknown; error: { message: string } | null };
const ok = (data: unknown): Answer => ({ data, error: null });
const timeout: Answer = { data: null, error: { message: "canceling statement due to statement timeout" } };

/** Every table read is empty and counts 0; the two expiry functions answer as the cell says. No `rows`: no functions. */
function client(rows: Answer | null, count: Answer = ok(0), firstTableRead: Answer = ok([])) {
  let reads = 0;
  const table = () => {
    const chain: any = {};
    for (const step of ["select", "eq", "or", "is", "in", "gt", "gte", "lt", "order", "limit", "range"]) chain[step] = () => chain;
    chain.then = (resolve: (value: unknown) => unknown) => resolve({ ...(reads++ === 0 ? firstTableRead : ok([])), count: 0 });
    return chain;
  };
  const rpc = async (name: string) => (name === "job_expiry_candidate_count" ? count : rows);
  return (rows ? { from: table, rpc } : { from: table }) as any;
}

let printed: string[] = [];
beforeEach(() => {
  printed = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { printed.push(parts.map(String).join(" ")); });
  }
});
afterEach(() => vi.restoreAllMocks());

const line = (label: string) => printed.filter((l) => l.includes(label)).join("\n");
const run = (supabase: any, dryRun = true) => runJobCleanup(supabase, { dryRun, skipUnseenCheck: true });

describe("a count that the stage did not produce is a failed stage, never a printed 0", () => {
  it.each([["null", null], ["undefined", undefined], ["an empty string", ""], ["false", false], ["an empty array", []], ["rows without the field", [{ id: "job-1" }]]])(
    "the count function answers %s",
    async (_, answer) => {
      const result = await run(client(ok([]), ok(answer)));
      expect(line("Expiry backlog:")).toBe("");
      expect(result.backlogCandidates).toBeNull();
      expect(result.failures.map((f) => f.stage)).toEqual(["count-backlog"]);
      expect(cleanupExitCode(result)).toBe(1);
    }
  );

  it.each([
    ["the function times out", client(timeout)],
    ["the function answers no rows array", client(ok(null))],
    ["the table read times out", client(null, undefined, timeout)],
    ["the table read answers no rows array", client(null, undefined, ok(null))],
  ])("%s: the read prints no number, and nothing reads as a clean result", async (_, supabase) => {
    const result = await run(supabase);
    expect(line("Expiry read:")).toBe("   - [Cleanup] Expiry read: FAILED, so this read has no candidate count.");
    expect(line("No active jobs found matching expiration criteria")).toBe("");
    expect(result.failures.map((f) => f.stage)).toEqual(["select-expired"]);
  });
});

describe("a measured zero is an answer, and it stays one", () => {
  it("prints the 0 of the count and of the read, in the words they had", async () => {
    const result = await run(client(ok([]), ok(0)));
    expect(line("Expiry backlog:")).toBe("   - [Cleanup] Expiry backlog: 0 candidate row(s) (counted by job_expiry_candidate_count).");
    expect(line("Expiry read:")).toBe("   - [Cleanup] Expiry read: 0 candidate row(s) over 1 page(s), reached the end of the set");
    expect(line("No active jobs found matching expiration criteria")).not.toBe("");
    expect(result.backlogCandidates).toBe(0);
    expect(result.failures).toEqual([]);
  });
});

describe("the backlog is not a field of a candidate row", () => {
  it("the row that the applied function returns has no total_count, and cleanup takes the backlog from the count", async () => {
    // The newest migration that creates the function, so a later one that brings the field back turns this red.
    const file = readdirSync("supabase/migrations").sort()
      .filter((name) => /create or replace function public\.job_expiry_candidates\(/.test(readFileSync(`supabase/migrations/${name}`, "utf8")))
      .pop();
    const db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.jobs (id uuid primary key default gen_random_uuid(), title text, company text, source text, source_id text,
        source_type text, last_seen_at timestamptz, posted_at timestamptz, expires_at timestamptz, is_active boolean default true);
      create table public.job_board_seen (source_id text primary key, seen_at timestamptz not null);
      insert into public.jobs (title, company, source, source_id, last_seen_at, posted_at)
        values ('Role', 'Acme', 'greenhouse', 'greenhouse:acme', now() - interval '90 days', now() - interval '90 days');`);
    await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
    const { rows } = await db.query<Record<string, unknown>>(
      "select * from public.job_expiry_candidates(now(), now() - interval '7 days', now() - interval '45 days', now() - interval '1825 days', false, 10)"
    );
    await db.close();
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0])).not.toContain("total_count");

    // The caller's half: a row that did carry one is not where the number comes from.
    const result = await run(client(ok(rows.map((row) => ({ ...row, total_count: 438695 }))), ok(null)));
    expect(result.backlogCandidates).toBeNull();
    expect(printed.join("\n")).not.toMatch(/438,?695/);
  });
});
