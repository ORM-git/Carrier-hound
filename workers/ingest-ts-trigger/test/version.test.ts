import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";

const get = async (path: string, env: Partial<Env>) =>
  worker.fetch(new Request(`https://worker.test${path}`), env as Env);

describe("GET /version", () => {
  it("reports the commit and build time the deploy workflow injected", async () => {
    const res = await get("/version", { WORKER_COMMIT: "abc1234", WORKER_BUILT_AT: "2026-12-13T02:00:00Z" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({
      worker: "carrier-hound-ingest-ts-trigger",
      commit: "abc1234",
      builtAt: "2026-12-13T02:00:00Z",
    });
  });

  it("says unknown rather than guessing when it was deployed by hand", async () => {
    const res = await get("/version", {});
    expect((await res.json()) as any).toMatchObject({ commit: "unknown", builtAt: "unknown" });
  });

  it("still answers 404 everywhere else", async () => {
    expect((await get("/dispatch", {})).status).toBe(404);
  });
});
