import { describe, expect, it } from "vitest";
import { buildLifecycleEvent } from "../lifecycleEvents";
import { persistLifecycleEvent } from "../persistLifecycleEvent";

const event = buildLifecycleEvent({ jobId: "b7f2c0aa-0000-4000-8000-0000000000aa", kind: "seen", at: "2026-12-01T01:00:00.000Z" });

describe("row 35 persistLifecycleEvent (wiring writer)", () => {
  it("forwards the lifecycle-events-v1 object verbatim as the single jsonb argument", async () => {
    const calls: unknown[] = [];
    const client = { rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: "b7f2c0aa-0000-4000-8000-000000000002" }; } };
    const r = await persistLifecycleEvent(client, event);
    expect(r).toEqual({ ok: true, id: "b7f2c0aa-0000-4000-8000-000000000002" });
    expect(calls).toEqual([["record_job_lifecycle_event", { p: event }]]);
  });

  it("an RPC error returns ok:false and never throws", async () => {
    const client = { rpc: async () => ({ error: { message: "function public.record_job_lifecycle_event(jsonb) does not exist" } }) };
    const r = await persistLifecycleEvent(client, event);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("record_job_lifecycle_event");
  });

  it("a thrown client error returns ok:false and never throws", async () => {
    const client = { rpc: async () => { throw new Error("network down"); } };
    expect(await persistLifecycleEvent(client, event)).toEqual({ ok: false, error: "network down" });
  });

  it("a non-string data payload still reports ok with id null", async () => {
    const client = { rpc: async () => ({ data: null }) };
    expect(await persistLifecycleEvent(client, event)).toEqual({ ok: true, id: null });
  });
});
