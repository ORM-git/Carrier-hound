import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/ai/serviceHandler", () => ({
  getRuntimeEnv: () => undefined,
  getSupabaseAdminClient: () => ({ rpc }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => { throw new Error("no ctx in test"); } }));

import { GET } from "../categories/route";

const call = async (qs = "") => {
  const res = await GET(new Request(`http://t/api/jobs/categories${qs}`));
  return { status: res.status, body: await res.json() };
};

afterEach(() => rpc.mockReset());

describe("GET /api/jobs/categories", () => {
  it("returns the data's categories, Data among them, with the taxonomy's labels", async () => {
    rpc.mockResolvedValue({
      data: [
        { category: "engineering", n: 2249 },
        { category: "data", n: 221 },
        { category: "other", n: 1128 },
        { category: "retail", n: 1 },
      ],
      error: null,
    });
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.degraded).toBe(false);
    expect(body.categories.map((c: any) => c.id)).toEqual(["engineering", "other", "data", "retail"].filter((id) => id !== "other").concat("other"));
    expect(body.categories.find((c: any) => c.id === "data")).toEqual({ id: "data", label: "Data & Analytics", count: 221 });
  });

  it("passes the reader's filters to the same count the feed uses", async () => {
    rpc.mockResolvedValue({ data: [{ category: "hospitality", n: 63 }], error: null });
    await call("?countryCode=IN&jobType=full-time");
    expect(rpc).toHaveBeenCalledWith("jobs_category_counts", { p_country_code: "IN", p_job_type: "full-time" });
  });

  it("offers no category at all when the count cannot be read, rather than a stale hand-kept list", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "function does not exist" } });
    const { body } = await call();
    expect(body).toEqual({ categories: [], degraded: true });
  });
});
