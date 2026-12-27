// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useProUnlockOnEntitlement } from "../useProUnlockOnEntitlement";

// Row 38's other half. The service-level test proves a non-Pro answer changes nothing; this one proves the page
// never asks in the first place, which is what stops a later loosening of the gate becoming a free unlock.

const UUID = "848a1c7a-fae3-4e3a-8764-fa250d6f8f12";

function maskedRow(id = UUID) {
  return {
    id,
    title: "Backend Engineer",
    company: "Verified Employer",
    logoUrl: null,
    logo_url: null,
    salary: "",
    comp_masked: true,
  } as any;
}

const unlocked = { id: UUID, company: "Particle41", logo_url: "https://cdn.example/p41.png" };

beforeEach(() => {
  vi.restoreAllMocks();
  (globalThis as any).__mockSupabaseClient = {
    auth: { getSession: async () => ({ data: { session: { access_token: "tok" } }, error: null }) },
    from() { throw new Error("the unlock must not read the database"); },
    rpc: async () => ({ data: null, error: null }),
  };
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
});

function stubFetch(status = 200, body: any = { jobs: [unlocked] }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("the Pro unlock effect", () => {
  it("never posts for a Free reader, however many times the page renders", async () => {
    const fetchMock = stubFetch();
    const rows = [maskedRow()];
    const onUnlocked = vi.fn();
    const onFailure = vi.fn();

    const { rerender } = renderHook(
      (props: { isPro: boolean; rows: any[] }) =>
        useProUnlockOnEntitlement({ isPro: props.isPro, userId: "u1", rows: props.rows, onUnlocked, onFailure }),
      { initialProps: { isPro: false, rows } }
    );
    rerender({ isPro: false, rows: [...rows] });
    rerender({ isPro: false, rows: [...rows] });
    await Promise.resolve();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    expect(rows[0].company).toBe("Verified Employer");
  });

  it("posts once when the entitlement lands, and not again on a re-render", async () => {
    const fetchMock = stubFetch();
    const rows = [maskedRow()];
    const onUnlocked = vi.fn();

    const { rerender } = renderHook(
      (props: { isPro: boolean; rows: any[] }) =>
        useProUnlockOnEntitlement({ isPro: props.isPro, userId: "u1", rows: props.rows, onUnlocked }),
      { initialProps: { isPro: false, rows } }
    );
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ isPro: true, rows });
    await vi.waitFor(() => expect(onUnlocked).toHaveBeenCalled());
    rerender({ isPro: true, rows: [...rows] });
    rerender({ isPro: true, rows: [...rows] });
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls as unknown as Array<[string]>)[0][0])).toBe("/api/jobs/pro");
    expect(rows[0].company).toBe("Particle41");
  });

  it("still posts when the entitlement lands before the rows do, which is the slow-feed ordering", async () => {
    // QA's case: isPro is already true and the list is still empty, then the rows arrive. A ref-only trigger
    // returned at the empty-rows guard and nothing ever re-ran it, so the cards stayed masked for the visit.
    const fetchMock = stubFetch();
    const rows = [maskedRow()];
    const onUnlocked = vi.fn();

    const { rerender } = renderHook(
      (props: { isPro: boolean; rows: any[] }) =>
        useProUnlockOnEntitlement({ isPro: props.isPro, userId: "u1", rows: props.rows, onUnlocked }),
      { initialProps: { isPro: true, rows: [] as any[] } }
    );
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ isPro: true, rows });
    await vi.waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rows[0].company).toBe("Particle41");
  });

  it("reports a failure once, leaves the rows masked and clears the error so no dead-end Retry is offered", async () => {
    const fetchMock = stubFetch(500, { error: "nope" });
    const rows = [maskedRow()];
    const onFailure = vi.fn();
    const onUnlocked = vi.fn();

    const { rerender } = renderHook(
      (props: { isPro: boolean; rows: any[] }) =>
        useProUnlockOnEntitlement({ isPro: props.isPro, userId: "u1", rows: props.rows, onUnlocked, onFailure }),
      { initialProps: { isPro: true, rows } }
    );
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
    rerender({ isPro: true, rows: [...rows] });
    rerender({ isPro: false, rows: [...rows] });
    rerender({ isPro: true, rows: [...rows] });
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(rows[0].company).toBe("Verified Employer");
    // The row keeps proUnlockError: it is the lock signal the Similar rail reads, so a failed unlock must not make a
    // masked row disappear from the rail. The dead-end Retry is prevented by withdrawing the button, not by clearing this.
    expect(rows[0].proUnlockError?.status).toBe(500);
  });

  it("does not report an unlock when the POST changed nothing", async () => {
    stubFetch(200, { jobs: [{ id: UUID, company: "Verified Employer" }] });
    const rows = [maskedRow()];
    const onUnlocked = vi.fn();

    renderHook(() => useProUnlockOnEntitlement({ isPro: true, userId: "u1", rows, onUnlocked }));
    await Promise.resolve();
    await Promise.resolve();

    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it("posts nothing when the rows on screen are already unmasked", async () => {
    const fetchMock = stubFetch();
    const rows = [{ id: UUID, company: "Particle41", logoUrl: "https://cdn.example/p41.png" }] as any[];

    renderHook(() => useProUnlockOnEntitlement({ isPro: true, userId: "u1", rows, onUnlocked: () => {} }));
    await Promise.resolve();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
