import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Row 38: a cold signed-in load leaves before billing answers, and the feed's queryKey deliberately excludes isPro,
// so the feed never re-runs and the Pro unlock never fires. The rows stay masked, and the cards with no logo are
// hidden. unlockProJobDetails is the one POST the page issues when the entitlement lands, over ids it already holds.

const UUID = "848a1c7a-fae3-4e3a-8764-fa250d6f8f12";

function maskedRow(id = UUID) {
  return {
    id,
    title: "Backend Engineer",
    company: "Verified Employer",
    companyId: null,
    company_id: null,
    location: "",
    logoUrl: null,
    logo_url: null,
    salary: "",
    comp_masked: true,
    skills: [],
    description: "",
    matchScore: null,
  } as any;
}

function client(session: any) {
  return {
    auth: { getSession: async () => ({ data: { session }, error: null }) },
    from() { throw new Error("unlock must not read the database"); },
    rpc: async () => ({ data: null, error: null }),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  (globalThis as any).__mockSupabaseClient = client({ access_token: "tok" });
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
});

async function load() {
  return import("@/lib/jobs/service");
}

describe("the Pro unlock the page runs when the entitlement lands", () => {
  it("posts the ids already on screen once and unmasks them in place", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          jobs: [{ id: UUID, company: "Particle41", logo_url: "https://cdn.example/p41.png", salary_min: 120000, salary_display: "$120k" }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const { unlockProJobDetails } = await load();
    const rows = [maskedRow()];
    const res = await unlockProJobDetails(rows);

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchMock.mock.calls as unknown as Array<[string, any]>)[0];
    expect(String(url)).toBe("/api/jobs/pro");
    expect(JSON.parse(init.body).ids).toEqual([UUID]);
    expect(rows[0].company).toBe("Particle41");
    expect(rows[0].logoUrl).toBe("https://cdn.example/p41.png");
    expect(rows[0].proUnlockError).toBeUndefined();
  });

  it("changes nothing when the server answers the same masked rows, which is what a non-Pro session gets", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ jobs: [{ id: UUID, company: "Verified Employer" }] }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const { unlockProJobDetails } = await load();
    const rows = [maskedRow()];
    const res = await unlockProJobDetails(rows);

    expect(res.ok).toBe(true);
    expect(rows[0].company).toBe("Verified Employer");
    expect(rows[0].logoUrl).toBeNull();
  });

  it("does not post at all without a session, so a signed-out reader can never trigger it", async () => {
    (globalThis as any).__mockSupabaseClient = client(null);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { unlockProJobDetails } = await load();
    const res = await unlockProJobDetails([maskedRow()]);

    // Nothing to unlock without a session, and no error to report: the caller must not treat this as a failure.
    expect(res.ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks the rows on a failed unlock and answers ok: false so the caller reports it once instead of retrying", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "nope" }), { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const { unlockProJobDetails } = await load();
    const rows = [maskedRow()];
    const res = await unlockProJobDetails(rows);

    expect(res.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rows[0].proUnlockError?.status).toBe(500);
    expect(rows[0].company).toBe("Verified Employer");
  });

  it("posts nothing for an empty list", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { unlockProJobDetails } = await load();
    const res = await unlockProJobDetails([]);

    expect(res.ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
