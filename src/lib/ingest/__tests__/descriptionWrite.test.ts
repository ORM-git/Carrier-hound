import { describe, expect, it, vi } from "vitest";
import { shouldReplaceStoredBody } from "../descriptionWrite";
import { updateExistingJobs } from "../../../../scripts/ingest";

/**
 * The ingest update path wrote the adapter's text over the stored body, and adapters do send stubs: 873 rows lost
 * real bodies to 27-47 character summaries in the 16 Dec 02:15-02:19Z pass. Nothing wrote their scoring_inputs, so
 * those rows simply stopped being derivable. The rule: the incoming text replaces the stored one only when it is at
 * least as long.
 */
describe("shouldReplaceStoredBody", () => {
  const longBody =
    "We are hiring a senior backend engineer to own our Python services, the SQL pipelines behind them and the AWS infrastructure they run on. You will work with product and data teams.";

  it("keeps a stored body when the incoming one is a 27 character stub", () => {
    expect(shouldReplaceStoredBody(longBody, "Apply now at our careers page.")).toBe(false);
  });

  it("writes when the incoming body is longer than the stored one", () => {
    expect(shouldReplaceStoredBody("Short summary.", longBody)).toBe(true);
  });

  it("writes when nothing is stored yet", () => {
    expect(shouldReplaceStoredBody(null, longBody)).toBe(true);
    expect(shouldReplaceStoredBody("", longBody)).toBe(true);
  });

  it("writes on an equal length, so a corrected posting of the same size still lands", () => {
    const corrected = longBody.slice(0, -1) + "!";
    expect(corrected.length).toBe(longBody.length);
    expect(shouldReplaceStoredBody(longBody, corrected)).toBe(true);
  });

  it("never erases a body with an empty or whitespace-only incoming text", () => {
    expect(shouldReplaceStoredBody(longBody, "")).toBe(false);
    expect(shouldReplaceStoredBody(longBody, "   \n ")).toBe(false);
  });

  it("compares trimmed lengths, because padding is not content", () => {
    expect(shouldReplaceStoredBody(`  ${longBody}  `, longBody)).toBe(true);
  });
});

/** A fake Supabase client that records what the update pass would write. */
function fakeClient(stored: Array<{ job_id: string; description_text: string }>) {
  const upserts: any[][] = [];
  const client = {
    from(table: string) {
      if (table === "job_descriptions") {
        return {
          select: () => ({ in: async (_col: string, ids: string[]) => ({ data: stored.filter((s) => ids.includes(s.job_id)), error: null }) }),
          upsert: async (rows: any[]) => {
            upserts.push(rows);
            return { error: null };
          },
        };
      }
      return {
        update: () => ({ eq: () => ({ lt: () => ({ select: async () => ({ data: [{ id: "row" }], error: null }) }) }) }),
      };
    },
  };
  return { client, upserts };
}

const stats = () => ({ inserted: 0, updated: 0, failed: 0, writtenSourceJobIds: new Set<string>() }) as any;

describe("the ingest update pass", () => {
  const longBody =
    "We are hiring a senior backend engineer to own our Python services, the SQL pipelines behind them and the AWS infrastructure they run on.";
  const stub = "Apply now at our careers page.";

  it("does not overwrite a long stored body with the adapter's 27 character stub", async () => {
    const { client, upserts } = fakeClient([{ job_id: "job-1", description_text: longBody }]);
    const error = await updateExistingJobs(
      client,
      [{ id: "job-1", item: { title: "Backend Engineer" }, original: { source_job_id: "s1", description: stub } as any }],
      stats(),
      true
    );
    expect(error).toBeNull();
    expect(upserts).toEqual([]);
  });

  it("still writes a longer incoming body over a shorter stored one", async () => {
    const { client, upserts } = fakeClient([{ job_id: "job-2", description_text: "Short summary." }]);
    await updateExistingJobs(
      client,
      [{ id: "job-2", item: { title: "Backend Engineer" }, original: { source_job_id: "s2", description: longBody } as any }],
      stats(),
      true
    );
    expect(upserts.length).toBe(1);
    expect(upserts[0][0].description_text).toBe(longBody);
  });

  it("keeps stored bodies when the stored-body read itself fails", async () => {
    const upserts: any[][] = [];
    const client = {
      from(table: string) {
        if (table === "job_descriptions") {
          return {
            select: () => ({ in: async () => ({ data: null, error: { message: "boom" } }) }),
            upsert: async (rows: any[]) => {
              upserts.push(rows);
              return { error: null };
            },
          };
        }
        return { update: () => ({ eq: () => ({ lt: () => ({ select: async () => ({ data: [{ id: "row" }], error: null }) }) }) }) };
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await updateExistingJobs(
      client,
      [{ id: "job-3", item: { title: "Backend Engineer" }, original: { source_job_id: "s3", description: longBody } as any }],
      stats(),
      true
    );
    warn.mockRestore();
    expect(upserts).toEqual([]);
  });
});
