import { describe, expect, it } from "vitest";
import { writeJobsByCanonicalIdentity } from "../../../../scripts/utils/canonicalJobWrite";

type Row = Record<string, any>;
function fakeDb(initial: Row[], opts: { hideInserted?: boolean } = {}) {
  const db: Row[] = initial.map((r) => ({ ...r }));
  let seq = 100;
  const api: any = {
    _db: db,
    from(_t: string) {
      const q: any = { cols: "", f: {} as Row, inn: null as string[] | null };
      q.select = (c: string) => { q.cols = c; return q; };
      q.eq = (k: string, v: string) => { q.f[k] = v; return q; };
      q.in = (_k: string, v: string[]) => { q.inn = v; return q; };
      q.upsert = async (rows: Row[]) => { rows.forEach((r) => { const i = db.findIndex((d) => d.id === r.id); if (i >= 0) db[i] = { ...db[i], ...r }; }); return { error: null }; };
      q.insert = async (rows: Row[]) => { rows.forEach((r) => db.push({ ...r, id: `new-${seq++}`, __hidden: !!opts.hideInserted })); return { error: null }; };
      q.then = (res: any) => res({
        data: db.filter((d) => !d.__hidden && Object.entries(q.f).every(([k, v]) => d[k] === v) && (!q.inn || q.inn.includes(d.source_job_id))),
        error: null,
      });
      return q;
    },
  };
  return api;
}
const row = (n: number, o: Row = {}) => ({ source: "greenhouse", source_id: "greenhouse:acme", source_job_id: `acme-${n}`, title: `T${n}`, ...o });

describe("canonical writer returnIds (row 35)", () => {
  it("default call shape is unchanged: no ids, no extra fields", async () => {
    const db = fakeDb([{ id: "e1", ...row(1) }]);
    const r = await writeJobsByCanonicalIdentity(db, [row(1), row(2)], { allowUpdates: true });
    expect(r).toEqual({ inserted: 1, updated: 1, skippedExisting: 0 });
  });
  it("returns ids of updated, skipped-existing and newly inserted rows", async () => {
    const db = fakeDb([{ id: "e1", ...row(1) }]);
    const r = await writeJobsByCanonicalIdentity(db, [row(1), row(2)], { allowUpdates: true, returnIds: true });
    expect(r.jobIds).toHaveLength(2);
    expect(r.jobIds).toContain("e1");
    expect(r.unattributed).toBe(0);
    const db2 = fakeDb([{ id: "e1", ...row(1) }]);
    const r2 = await writeJobsByCanonicalIdentity(db2, [row(1)], { allowUpdates: false, returnIds: true });
    expect(r2).toMatchObject({ skippedExisting: 1, jobIds: ["e1"], unattributed: 0 });
  });
  it("an inserted row whose id cannot be recovered is counted unattributed, not invented", async () => {
    const db = fakeDb([], { hideInserted: true });
    const r = await writeJobsByCanonicalIdentity(db, [row(5)], { allowUpdates: true, returnIds: true });
    expect(r).toMatchObject({ inserted: 1, jobIds: [], unattributed: 1 });
  });
  it("keeps the existing row's source (id still returned) for a board twin", async () => {
    const db = fakeDb([{ id: "gh-1", ...row(1) }]);
    const r = await writeJobsByCanonicalIdentity(db, [row(1, { source: "greenhouse-board" })], { allowUpdates: true, returnIds: true });
    expect(r.jobIds).toEqual(["gh-1"]);
    expect(db._db.find((d: Row) => d.id === "gh-1").source).toBe("greenhouse");
  });
});
