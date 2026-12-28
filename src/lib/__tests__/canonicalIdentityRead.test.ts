import { describe, expect, it } from "vitest";
import { findExistingJobs } from "../../../scripts/utils/canonicalJobWrite";

/**
 * One identity read per board instead of two (23 Dec 2026, re-cut 28 Dec).
 *
 * The canonical pass already answers for every row it matched, so the legacy pass only has to look at the rest. On an
 * unchanged board - every row canonical - that removes a whole round trip per board, measured at about 250 ms in the
 * trace. The cells below pin both halves: the read that is saved, and the rows that must still be looked up through
 * the legacy identity, because dropping those would re-insert an existing row as a duplicate.
 */

type Read = { eqCol: string; eqVal: string; ids: string[] };

function fakeClient(existing: Array<Record<string, any>>) {
  const reads: Read[] = [];
  const supabase: any = {
    from: () => ({
      select: () => {
        const chain: any = {
          eq: (eqCol: string, eqVal: string) => {
            const q: any = {
              in: async (_col: string, ids: string[]) => {
                reads.push({ eqCol, eqVal, ids });
                const hit = existing.filter(
                  (r) => String(r[eqCol]) === String(eqVal) && ids.includes(String(r.source_job_id))
                );
                return { data: hit, error: null };
              },
            };
            return q;
          },
        };
        return chain;
      },
    }),
  };
  return { supabase, reads };
}

const row = (source: string, source_id: string | null, source_job_id: string) => ({ source, source_id, source_job_id });

describe("the legacy identity pass only reads the rows the canonical pass missed", () => {
  it("issues no legacy read at all when every row is canonical and found", async () => {
    const rows = [row("greenhouse", "acme", "1"), row("greenhouse", "acme", "2")];
    const { supabase, reads } = fakeClient([
      { id: "j1", source: "greenhouse", source_id: "acme", source_job_id: "1" },
      { id: "j2", source: "greenhouse", source_id: "acme", source_job_id: "2" },
    ]);
    const found = await findExistingJobs(supabase, rows, { canonical: true });
    expect(found.map((f) => f?.id)).toEqual(["j1", "j2"]);
    // One read, and it is the canonical one: the saving is the second round trip, gone.
    expect(reads).toHaveLength(1);
    expect(reads[0].eqCol).toBe("source_id");
  });

  it("still reads a row with no source_id through the legacy identity", async () => {
    const rows = [row("wpjobs", null, "9")];
    const { supabase, reads } = fakeClient([{ id: "legacy-9", source: "wpjobs", source_id: null, source_job_id: "9" }]);
    const found = await findExistingJobs(supabase, rows, { canonical: true });
    expect(found[0]?.id).toBe("legacy-9");
    expect(reads.some((r) => r.eqCol === "source")).toBe(true);
  });

  it("still reads a canonical miss through the legacy identity, so a pre-source_id row is not re-inserted", async () => {
    const rows = [row("greenhouse", "acme", "7")];
    const { supabase, reads } = fakeClient([{ id: "old-7", source: "greenhouse", source_id: null, source_job_id: "7" }]);
    const found = await findExistingJobs(supabase, rows, { canonical: true });
    expect(found[0]?.id).toBe("old-7");
    expect(reads.map((r) => r.eqCol)).toEqual(["source_id", "source"]);
  });

  it("keeps the legacy schema's single read when canonical identity is off", async () => {
    const rows = [row("greenhouse", null, "3")];
    const { supabase, reads } = fakeClient([{ id: "j3", source: "greenhouse", source_id: null, source_job_id: "3" }]);
    const found = await findExistingJobs(supabase, rows, { canonical: false });
    expect(found[0]?.id).toBe("j3");
    expect(reads.map((r) => r.eqCol)).toEqual(["source"]);
  });
});
