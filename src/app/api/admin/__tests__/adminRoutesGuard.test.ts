import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: vi.fn(async () => ({ isAdmin: false, user: null })),
  getSupabaseAdmin: vi.fn(() => { throw new Error("must not be reached for non-admins"); }),
  isEmailInAdminList: () => false,
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: vi.fn(async () => true) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { GET as auditGet } from "../audit-log/route";
import { GET as billingGet } from "../billing/route";
import { GET as scrapersGet } from "../scrapers/route";
import { GET as aiGet } from "../ai-usage/route";
import { GET as meGet } from "../me/route";
import { GET as exportGet } from "../users/export/route";
import { POST as logoutPost } from "../users/force-logout/route";
import { POST as deletePost } from "../users/delete/route";

const get = (p: string) => new Request(`https://x.test${p}`);
const post = (p: string) => new Request(`https://x.test${p}`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });

import { GET as rcGet, PUT as rcPut } from "../runtime-controls/route";
import { GET as jobsGet } from "../jobs/route";
import { GET as promoGet, POST as promoPost, PATCH as promoPatch } from "../promo-codes/route";
import { GET as usageGet } from "../usage-abuse/route";
import { GET as companiesGet } from "../companies/route";
import { GET as flagsGet, PUT as flagsPut } from "../flags/route";
import { GET as srcGet, PUT as srcPut } from "../sources/route";

describe("new admin APIs deny non-admins before touching any data", () => {
  it.each([
    ["audit-log", () => auditGet(get("/api/admin/audit-log"))],
    ["billing", () => billingGet(get("/api/admin/billing"))],
    ["scrapers", () => scrapersGet(get("/api/admin/scrapers"))],
    ["ai-usage", () => aiGet(get("/api/admin/ai-usage"))],
    ["me", () => meGet(get("/api/admin/me"))],
    ["flags GET", () => flagsGet(get("/api/admin/flags"))],
    ["flags PUT", () => flagsPut(new Request("https://x.test/api/admin/flags", { method: "PUT", body: "{}" }))],
    ["jobs", () => jobsGet(get("/api/admin/jobs"))],
    ["promo-codes GET", () => promoGet(get("/api/admin/promo-codes"))],
    ["promo-codes POST", () => promoPost(post("/api/admin/promo-codes"))],
    ["promo-codes PATCH", () => promoPatch(new Request("https://x.test/api/admin/promo-codes", { method: "PATCH", body: "{}" }))],
    ["usage-abuse", () => usageGet(get("/api/admin/usage-abuse"))],
    ["companies", () => companiesGet(get("/api/admin/companies"))],
    ["sources GET", () => srcGet(get("/api/admin/sources"))],
    ["sources PUT", () => srcPut(new Request("https://x.test/api/admin/sources", { method: "PUT", body: "{}" }))],
    ["runtime-controls GET", () => rcGet(get("/api/admin/runtime-controls"))],
    ["runtime-controls PUT", () => rcPut(new Request("https://x.test/api/admin/runtime-controls", { method: "PUT", body: "{}" }))],
    ["users/export", () => exportGet(get("/api/admin/users/export?userId=11111111-1111-4111-8111-111111111111"))],
    ["users/force-logout", () => logoutPost(post("/api/admin/users/force-logout"))],
    ["users/delete", () => deletePost(post("/api/admin/users/delete"))],
  ])("%s returns 403", async (_n, call) => {
    const res = await call();
    expect(res?.status).toBe(403);
  });

  it("the audit log route exports no mutating handlers", async () => {
    const mod: Record<string, unknown> = await import("../audit-log/route");
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(mod[m]).toBeUndefined();
  });
});
