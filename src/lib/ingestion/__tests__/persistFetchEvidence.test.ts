import { describe, expect, it } from "vitest";
import { buildFetchEvidence } from "../fetchEvidence";
import { persistFetchEvidence } from "../persistFetchEvidence";

const evidence = buildFetchEvidence({
  source: "greenhouse",
  board: "acme",
  pipeline: "ts",
  schemaMappingVersion: "gh-v3",
  startedAt: "2026-11-30T10:00:00.000Z",
  finishedAt: "2026-11-30T10:00:02.000Z",
  pages: [{ index: 0, status: "ok", httpStatus: 200, jobsReturned: 3 }],
  reportedTotal: 3,
  mappedJobs: 3,
});

describe("row 78 persistFetchEvidence (unwired writer)", () => {
  it("forwards the fetch-evidence-v1 object verbatim as the single jsonb argument", async () => {
    const calls: unknown[] = [];
    const client = { rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: "b7f2c0aa-0000-4000-8000-000000000001" }; } };
    const r = await persistFetchEvidence(client, evidence);
    expect(r).toEqual({ ok: true, id: "b7f2c0aa-0000-4000-8000-000000000001" });
    expect(calls).toEqual([["record_job_fetch_evidence", { p: evidence }]]);
  });

  it("an RPC error returns ok:false and never throws", async () => {
    const client = { rpc: async () => ({ error: { message: "function public.record_job_fetch_evidence(jsonb) does not exist" } }) };
    const r = await persistFetchEvidence(client, evidence);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("record_job_fetch_evidence");
  });

  it("a thrown client error returns ok:false and never throws", async () => {
    const client = { rpc: async () => { throw new Error("network down"); } };
    const r = await persistFetchEvidence(client, evidence);
    expect(r).toEqual({ ok: false, error: "network down" });
  });

  it("a non-string data payload still reports ok with id null", async () => {
    const client = { rpc: async () => ({ data: null }) };
    expect(await persistFetchEvidence(client, evidence)).toEqual({ ok: true, id: null });
  });
});
