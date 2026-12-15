import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", () => ({ politeFetchJson: vi.fn() }));
import { politeFetchJson } from "../../../../scripts/utils/polite-fetch";
import { BreezyAdapter } from "../../../../scripts/adapters/breezy";

const src = { type: "breezy", name: "Acme (Breezy)", target: "acme" } as never;
const job = (extra: object = {}) => ({
  id: "bz-1",
  name: "Engineer",
  url: "https://acme.breezy.hr/p/bz-1",
  location: { name: "Berlin" },
  ...extra,
});
const mock = (v: unknown) => (politeFetchJson as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(v);

describe("breezy posting date", () => {
  it("takes published_at, not updated_at", async () => {
    mock([job({ published_at: "2026-01-02T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" })]);
    const [j] = await new BreezyAdapter().fetchJobs(src);
    expect(Date.parse(j.posted_at as string)).toBe(Date.parse("2026-01-02T00:00:00Z"));
  });

  it("stays unknown when published_at is absent, never borrowing updated_at", async () => {
    mock([job({ updated_at: "2026-12-01T00:00:00Z" })]);
    const [j] = await new BreezyAdapter().fetchJobs(src);
    expect(j.posted_at).toBeNull();
  });
});
