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

  it("does not rewrite a body that is already stored", () => {
    // The churn this stops: 48 GB of WAL in thirteen days, re-storing bytes that were already there. An identical
    // body is not a change, so it is not a write.
    expect(shouldReplaceStoredBody(longBody, longBody)).toBe(false);
  });

  it("treats a padding-only difference as no change, because padding is not content", () => {
    // Was `true` while the rule was length-only: the incoming body was "at least as long" and so replaced the
    // stored one, writing the same text plus whitespace. Trimming both sides first makes it the no-change case.
    expect(shouldReplaceStoredBody(`  ${longBody}  `, longBody)).toBe(false);
    expect(shouldReplaceStoredBody(longBody, `  ${longBody}  `)).toBe(false);
  });
});

/** A fake Supabase client that records what the update pass would write. */
function fakeClient(stored: Array<{ job_id: string; description_text: string }>) {
  const upserts: any[][] = [];
  const rescored: Array<{ id: string; scoring_inputs: any }> = [];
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
        update: (payload: any) => ({
          eq: (col: string, val: string) => {
            // The scoring_inputs re-derive is its own keyed update; the row update carries last_seen_at instead.
            if (payload && "scoring_inputs" in payload) {
              rescored.push({ id: val, scoring_inputs: payload.scoring_inputs });
              return Promise.resolve({ error: null });
            }
            return { lt: () => ({ select: async () => ({ data: [{ id: "row" }], error: null }) }) };
          },
        }),
      };
    },
  };
  return { client, upserts, rescored };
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

  it("does not write a body the row already stores", async () => {
    const { client, upserts } = fakeClient([{ job_id: "job-6", description_text: longBody }]);
    await updateExistingJobs(
      client,
      [{ id: "job-6", item: { title: "Backend Engineer" }, original: { source_job_id: "s6", title: "Backend Engineer", description: longBody } as any }],
      stats(),
      true
    );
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

  it("derives the value again when a much longer body replaces the snippet it was taken from", async () => {
    // The second half of the freeze rule: a value taken from a 90-character snippet used to outlive the real body
    // that replaced it, because nothing rewrote scoring_inputs on the update path.
    const snippet = "We are hiring a backend engineer for our platform team. Apply through the careers page.";
    const realBody = `${longBody} ${longBody} ${longBody}`;
    const { client, upserts, rescored } = fakeClient([{ job_id: "job-4", description_text: snippet }]);
    const error = await updateExistingJobs(
      client,
      [{ id: "job-4", item: { title: "Backend Engineer" }, original: { source_job_id: "s4", title: "Backend Engineer", description: realBody } as any }],
      stats(),
      true
    );
    expect(error).toBeNull();
    expect(upserts.length).toBe(1);
    expect(rescored.length).toBe(1);
    expect(rescored[0].id).toBe("job-4");
    expect(rescored[0].scoring_inputs.skills.length).toBeGreaterThan(0);
    expect(rescored[0].scoring_inputs.from).toBe(realBody.trim().length);
  });

  it("leaves the stored value alone when the body grew but not materially", async () => {
    const storedBody = longBody.repeat(8).slice(0, 1000);
    const grown = `${storedBody} ${longBody.slice(0, 150)}`.trim();
    expect(grown.length).toBeGreaterThan(storedBody.length);
    expect(grown.length).toBeLessThan(storedBody.length * 2);
    const { client, upserts, rescored } = fakeClient([{ job_id: "job-5", description_text: storedBody }]);
    await updateExistingJobs(
      client,
      [{ id: "job-5", item: { title: "Backend Engineer" }, original: { source_job_id: "s5", title: "Backend Engineer", description: grown } as any }],
      stats(),
      true
    );
    expect(upserts.length).toBe(1);
    expect(rescored).toEqual([]);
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
