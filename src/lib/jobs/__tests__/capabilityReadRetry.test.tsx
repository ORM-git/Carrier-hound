// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

vi.mock("@/lib/preferences/feedConstraints", () => ({ savedFeedConstraintsEnforced: () => true }));

import { useRequiredYearsCapability } from "@/lib/jobs/useRequiredYearsCapability";

/**
 * Owner, 13 Dec: a failed capability read must not quietly take the Pro filter controls away.
 *
 * GET /api/jobs/capabilities decides whether the server would honour the required-years range, the industry filter,
 * title exclusions, excluded skills and preferred-skills ranking. One failed read used to drop that answer, and every
 * control that depends on it was then offered as unavailable until the next TTL refresh - a Pro reader's paid filters
 * gone because of one blip. The read is retried once; a second failure still fails closed, exactly as before.
 */

const caps = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({
    requiredYearsFilter: true,
    industryFilter: true,
    titleExclusions: true,
    excludedSkillsFilter: true,
    preferredSkillsRanking: true,
    ...over,
  }),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the capability read", () => {
  it("retries once and keeps the Pro controls when the retry answers", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error("blip")).mockResolvedValue(caps());
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useRequiredYearsCapability());

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.capabilities?.industryFilter).toBe(true);
  });

  it("retries a non-ok answer too, not only a thrown request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValue(caps());
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useRequiredYearsCapability());

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still fails closed after the second failure, and does not keep asking", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("down"));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useRequiredYearsCapability());

    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.ready).toBe(false);
    // No answer means no control is offered on it.
    expect(result.current.capabilities).toBeNull();
  });

  it("does not offer a control the server said it would not honour", async () => {
    const fetchMock = vi.fn().mockResolvedValue(caps({ industryFilter: false }));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useRequiredYearsCapability());

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.capabilities?.industryFilter).toBe(false);
  });
});
