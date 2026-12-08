import { beforeEach, describe, expect, it, vi } from "vitest";

const H = "https://mock.supabase.co/storage/v1/object/public/company-logos/";
let jobs: any[] = [];
let companies: any[] = [];

function chain(rows: () => any[]) {
  const q: any = {
    select: () => q, or: () => q, eq: () => q, order: () => q, in: () => q,
    range: (from: number, to: number) =>
      Promise.resolve({ data: rows().slice(from, to + 1), error: null }),
    then: (res: any) => Promise.resolve({ data: rows(), error: null }).then(res),
  };
  return q;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: (t: string) => chain(() => (t === "jobs" ? jobs : companies)) }),
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimit: async () => ({ allowed: true }),
  TICKER_RATE_LIMIT: { maxRequests: 100, windowSeconds: 60 },
  tickerRateLimitStore: new Map(),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "mock-service-key";

async function run(): Promise<any[]> {
  const { GET } = await import("../route");
  const res = await GET(new Request("http://localhost/api/ticker"));
  expect(res.status).toBe(200);
  const body: any = await res.json();
  return Array.isArray(body) ? body : body.jobs;
}

function job(company: string, i: number, extra: any = {}) {
  return {
    id: `j${i}`,
    company,
    company_id: extra.company_id ?? null,
    title: `T${i}`,
    posted_at: new Date(Date.now() - i * 1000).toISOString(),
    created_at: null,
    logo_url: extra.logo_url ?? null,
  };
}

describe("ticker route only shows companies with a real logo", () => {
  beforeEach(() => { jobs = []; companies = []; });

  it("excludes logo-less companies and keeps hosted and bundled-official logos", async () => {
    jobs = [
      job("NoLogo Labs", 1),
      job("Warp", 2),
      job("Reddit", 3),                          // bundled official mark
      job("Asana", 4, { company_id: "c-asana" }), // hosted
    ];
    companies = [
      { id: "c-asana", name: "Asana", logo_url: H + "asana-hosted.png" },
    ];
    const list = await run();
    const names = list.map((r: any) => r.company);
    expect(names).toEqual(["Reddit", "Asana"]);
    expect(list.every((r: any) => typeof r.logo_url === "string" && r.logo_url.length > 0)).toBe(true);
  });

  it("pages past logo-less rows to fill the target with logoed companies", async () => {
    // 110 recent logo-less rows, then 30 rows across 10 logoed companies
    // (3 each; the per-company cap keeps 2), forcing a second page.
    jobs = [];
    for (let i = 1; i <= 110; i++) jobs.push(job(`NoLogo Co ${i}`, i));
    for (let i = 111; i <= 140; i++) {
      const co = ((i - 111) % 10) + 1;
      jobs.push(job(`LogoCo ${co}`, i, { company_id: `c-logo-${co}` }));
    }
    companies = [];
    for (let co = 1; co <= 10; co++) {
      companies.push({ id: `c-logo-${co}`, name: `LogoCo ${co}`, logo_url: `${H}lc${co}.png` });
    }
    const list = await run();
    expect(list).toHaveLength(20);
    expect(list.every((r: any) => typeof r.logo_url === "string" && r.logo_url.length > 0)).toBe(true);
    expect(list.some((r: any) => r.company.startsWith("NoLogo"))).toBe(false);
    const counts = new Map<string, number>();
    for (const r of list) counts.set(r.company, (counts.get(r.company) || 0) + 1);
    counts.forEach((n) => expect(n).toBeLessThanOrEqual(2));
  });

  it("reaches logoed companies that sit beyond the old 500-row scan limit", async () => {
    jobs = [];
    for (let i = 1; i <= 900; i++) jobs.push(job(`NoLogo Co ${i}`, i));
    for (let i = 901; i <= 960; i++) {
      const co = ((i - 901) % 10) + 1;
      jobs.push(job(`LogoCo ${co}`, i, { company_id: `c-logo-${co}` }));
    }
    companies = [];
    for (let co = 1; co <= 10; co++) {
      companies.push({ id: `c-logo-${co}`, name: `LogoCo ${co}`, logo_url: `${H}lc${co}.png` });
    }
    const list = await run();
    expect(list).toHaveLength(20);
    expect(list.every((r: any) => r.company.startsWith("LogoCo"))).toBe(true);
  });

  it("stops at the candidate cap (1200 rows) and never scans further", async () => {
    jobs = [];
    for (let i = 1; i <= 1300; i++) jobs.push(job(`NoLogo Co ${i}`, i));
    for (let i = 1301; i <= 1320; i++) jobs.push(job(`LogoCo ${i}`, i, { company_id: "c-late" }));
    companies = [{ id: "c-late", name: "LogoCo", logo_url: `${H}late.png` }];
    const { GET } = await import("../route");
    const res = await GET(new Request("http://localhost/api/ticker"));
    const body: any = await res.json();
    expect(Array.isArray(body) ? body : body.jobs).toEqual([]);
  });

  it("issues a bounded number of Supabase queries in the worst case (cap scan, nothing logoed)", async () => {
    jobs = [];
    for (let i = 1; i <= 1300; i++) jobs.push(job(`NoLogo Co ${i}`, i));
    companies = [];
    let calls = 0;
    const sb: any = await import("@supabase/supabase-js");
    const orig = sb.createClient;
    sb.createClient = () => ({ from: (t: string) => { calls++; return orig().from(t); } });
    try {
      vi.resetModules();
      const { GET } = await import("../route");
      await GET(new Request("http://localhost/api/ticker"));
    } finally { sb.createClient = orig; }
    expect(calls).toBeGreaterThanOrEqual(12);
    expect(calls).toBeLessThanOrEqual(40);
  });

  it("returns an empty list when no company has a logo (client hides the strip)", async () => {
    jobs = [job("NoLogo Labs", 1), job("Warp", 2)];
    companies = [];
    const list = await run();
    expect(list).toEqual([]);
  });
});
