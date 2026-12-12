/**
 * A moderation hide must survive the next ingest run.
 *
 * public.jobs is rewritten to `is_active = true, status = 'active'` by both ingest write paths, so a hide that
 * ingest does not exclude expires within one cycle of its source. These tests run the real write path over a
 * row that is already hidden and assert the row is still hidden afterwards: they fail if the exclusion in
 * scripts/ingest.ts or src/lib/jobs/moderationWrite.ts is dropped.
 */
import { readFileSync } from "fs";
import { describe, it, expect } from "vitest";
import { updateExistingJobs } from "../../../../scripts/ingest";
import { findExistingJobs, writeJobsByCanonicalIdentity } from "../../../../scripts/utils/canonicalJobWrite";
import {
  NOT_MODERATION_HIDDEN,
  isModerationHidden,
  partitionModerationHidden,
} from "@/lib/jobs/moderationWrite";

type Row = Record<string, any>;

/** In-memory public.jobs with PostgREST-shaped select and update, including the not-hidden filter. */
function fakeJobs(rows: Row[]) {
  const byId = new Map(rows.map((r) => [r.id, { ...r }]));
  const updates: Array<{ id: string; payload: Row; filter: string }> = [];
  const upserts: Row[][] = [];
  const client = {
    from(table: string) {
      if (table !== "jobs") throw new Error(`unexpected table ${table}`);
      return {
        select(cols: string) {
          const wanted = cols.split(",").map((c) => c.trim());
          return {
            eq(col: string, val: any) {
              return {
                async in(_col: string, ids: any[]) {
                  const hits = [...byId.values()].filter((r) => r[col] === val && ids.includes(r.source_job_id));
                  return { data: hits.map((r) => Object.fromEntries(wanted.filter((c) => c in r).map((c) => [c, r[c]]))), error: null };
                },
              };
            },
          };
        },
        update(payload: Row) {
          return {
            eq(_col: string, id: string) {
              return {
                async or(filter: string) {
                  const row = byId.get(id);
                  updates.push({ id, payload: { ...payload }, filter });
                  if (!row) return { error: null };
                  // PostgREST: `status.is.null,status.neq.hidden` matches every row that is not hidden.
                  if (filter === NOT_MODERATION_HIDDEN && row.status === "hidden") return { error: null };
                  Object.assign(row, payload);
                  return { error: null };
                },
              };
            },
          };
        },
        async upsert(payload: Row[]) {
          upserts.push(payload);
          for (const p of payload) {
            // ON CONFLICT (id): the payload replaces the whole row, exactly like PostgREST.
            const row = p.id ? byId.get(p.id) : [...byId.values()].find((r) => r.source === p.source && r.source_job_id === p.source_job_id);
            if (row) Object.assign(row, p);
            else byId.set(p.source_job_id, { id: p.source_job_id, ...p });
          }
          return { error: null };
        },
      };
    },
  };
  return { client, byId, updates, upserts };
}

const stats = () => ({ sourceName: "fixture", type: "greenhouse", fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 }) as any;

describe("moderation state survives ingest", () => {
  it("recognises only status 'hidden' as hidden, and treats a NULL status as not hidden", () => {
    expect(isModerationHidden({ status: "hidden" })).toBe(true);
    expect(isModerationHidden({ status: "active" })).toBe(false);
    expect(isModerationHidden({ status: "expired" })).toBe(false);
    expect(isModerationHidden({ status: null })).toBe(false);
    expect(isModerationHidden(undefined)).toBe(false);
  });

  it("the update filter is NULL-safe: a NULL-status row is still writable", () => {
    expect(NOT_MODERATION_HIDDEN).toBe("status.is.null,status.neq.hidden");
  });

  it("does not resurrect a hidden row through the existing-row update", async () => {
    const db = fakeJobs([
      { id: "hidden-1", source: "greenhouse", source_job_id: "gh-hidden", title: "Old title", status: "hidden", is_active: false },
      { id: "live-1", source: "greenhouse", source_job_id: "gh-live", title: "Old title", status: "active", is_active: true },
    ]);
    const item = { source: "greenhouse", source_job_id: "gh-hidden", title: "New title", is_active: true, status: "active" };
    const s = stats();
    const err = await updateExistingJobs(
      db.client,
      [
        { id: "hidden-1", item, original: {} as any },
        { id: "live-1", item: { ...item, source_job_id: "gh-live" }, original: {} as any },
      ],
      s,
      false,
      0,
    );

    expect(err).toBeNull();
    const hidden = db.byId.get("hidden-1")!;
    expect(hidden.status).toBe("hidden");
    expect(hidden.is_active).toBe(false);
    expect(hidden.title).toBe("Old title");
    const live = db.byId.get("live-1")!;
    expect(live.status).toBe("active");
    expect(live.title).toBe("New title");
    // The guard is on the write itself, so a hide landing between the lookup and the update still wins.
    expect(db.updates.every((u) => u.filter === NOT_MODERATION_HIDDEN)).toBe(true);
  });

  it("keeps a hidden row hidden when a run sees it again (identity lookup then batch write)", async () => {
    const db = fakeJobs([
      { id: "hidden-1", source: "greenhouse", source_job_id: "gh-1", title: "Old title", status: "hidden", is_active: false },
    ]);
    const payload = [{ source: "greenhouse", source_job_id: "gh-1", title: "Engineer", is_active: true, status: "active" }];

    const hits = await findExistingJobs(db.client, payload, { canonical: false });
    expect(hits[0]).toMatchObject({ id: "hidden-1", status: "hidden" });

    const { writable, hidden } = partitionModerationHidden(payload, hits);
    expect(hidden).toHaveLength(1);
    expect(writable).toHaveLength(0);

    // The legacy upsert only ever receives `writable`, so the hidden identity is not in the ON CONFLICT payload.
    for (const p of writable) {
      await (db.client.from("jobs") as any).upsert([p]);
    }
    expect(db.byId.get("hidden-1")!.status).toBe("hidden");
    expect(db.byId.get("hidden-1")!.is_active).toBe(false);
  });

  it("sends a row with no existing match straight through as writable", async () => {
    const db = fakeJobs([]);
    const payload = [{ source: "greenhouse", source_job_id: "gh-new", title: "Engineer", is_active: true, status: "active" }];
    const hits = await findExistingJobs(db.client, payload, { canonical: false });
    const { writable, hidden } = partitionModerationHidden(payload, hits);
    expect(writable).toEqual(payload);
    expect(hidden).toHaveLength(0);
  });

  it("the canonical writer (board-ingest's live path) does not write a hidden row back to live", async () => {
    const db = fakeJobs([
      { id: "hidden-1", source: "greenhouse", source_id: "greenhouse:acme", source_job_id: "acme-1", title: "Old", status: "hidden", is_active: false },
      { id: "live-1", source: "greenhouse", source_id: "greenhouse:acme", source_job_id: "acme-2", title: "Old", status: "active", is_active: true },
    ]);
    const payload = [
      { source: "greenhouse", source_id: "greenhouse:acme", source_job_id: "acme-1", title: "New", is_active: true, status: "active" },
      { source: "greenhouse", source_id: "greenhouse:acme", source_job_id: "acme-2", title: "New", is_active: true, status: "active" },
    ];

    const res = await writeJobsByCanonicalIdentity(db.client, payload, { allowUpdates: true });

    expect(res.preservedHidden).toBe(1);
    expect(res.updated).toBe(1);
    expect(res.inserted).toBe(0);
    expect(db.byId.get("hidden-1")).toMatchObject({ status: "hidden", is_active: false, title: "Old" });
    expect(db.byId.get("live-1")).toMatchObject({ status: "active", title: "New" });
    // the full-row upsert never carried the hidden row at all
    expect(db.upserts.flat().map((r: any) => r.id)).toEqual(["live-1"]);
  });

  it("scripts/ingest.ts wires both write paths to the exclusion", () => {
    const src = readFileSync("scripts/ingest.ts", "utf8");
    // existing-row update: filtered at the write
    expect(src).toContain(".or(NOT_MODERATION_HIDDEN)");
    // canonical path: a hidden identity lookup hit is dropped from toUpdate
    expect(src).toContain("if (isModerationHidden(hit)) {");
    // legacy ON CONFLICT path: hidden identities are dropped from the upsert payload
    expect(src).toContain("partitionModerationHidden(");
    expect(src).toContain(".upsert(legacySplit.writable, { onConflict: 'source,source_job_id' })");
    // the identity lookup has to read status, or nothing can tell a hidden row apart
    const canonical = readFileSync("scripts/utils/canonicalJobWrite.ts", "utf8");
    expect(canonical).toContain("source_job_id, status");
    // the canonical writer (board-ingest) consults moderation state before it upserts a full row
    expect(canonical).toContain("if (isModerationHidden(hit)) { preservedHidden++; return; }");
  });
});
