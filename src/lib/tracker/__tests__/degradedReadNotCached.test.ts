// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearTrackerMemoryState, getTrackedApplicationsWithStatus } from "../storage";

// A failed tracker read must not be remembered. The read is memoized for 30s; if the degraded answer were cached
// with a fresh timestamp, every later read (including the Retry button) would keep reporting degraded for the whole
// window even after the server is back.

const USER = "11111111-1111-4111-8111-111111111111";
const mockOrder = vi.fn();
const mockSupabase = {
  auth: {
    getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
  },
  from: vi.fn(() => ({ select: () => ({ eq: () => ({ order: mockOrder }) }) })),
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => mockSupabase }));

const row = {
  id: "22222222-2222-4222-8222-222222222222", job_id: "j1", job_title: "Engineer", company_name: "Acme",
  stage: "saved", updated_at: new Date().toISOString(), created_at: new Date().toISOString(),
};

describe("a degraded tracker read is not cached", () => {
  beforeEach(() => {
    localStorage.clear();
    clearTrackerMemoryState();
    vi.clearAllMocks();
  });

  it("the next read inside the TTL asks the server again and reports healthy once it answers", async () => {
    mockOrder.mockResolvedValueOnce({ data: null, error: new Error("boom") });
    const first = await getTrackedApplicationsWithStatus(USER);
    expect(first.degraded).toBe(true);

    mockOrder.mockResolvedValueOnce({ data: [row], error: null });
    const second = await getTrackedApplicationsWithStatus(USER);
    expect(mockOrder).toHaveBeenCalledTimes(2); // not served from a cached failure
    expect(second.degraded).toBe(false);
    expect(second.apps).toHaveLength(1);
  });

  it("a healthy read is still memoized inside the TTL", async () => {
    mockOrder.mockResolvedValueOnce({ data: [row], error: null });
    await getTrackedApplicationsWithStatus(USER);
    await getTrackedApplicationsWithStatus(USER);
    expect(mockOrder).toHaveBeenCalledTimes(1);
  });
});
