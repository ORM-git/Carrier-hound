import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", () => ({ politeFetchText: vi.fn() }));
import { politeFetchText } from "../../../../scripts/utils/polite-fetch";
import { ComeetAdapter } from "../../../../scripts/adapters/comeet";

const src = { type: "comeet", name: "Acme", target: "acme/C0.008" } as never;
const html = `<html><script>var POSITIONS_DATA = [{"name":"Engineer","uid":"A1","time_updated":"2026-12-11T04:36:18Z","url_comeet_hosted_page":"https://www.comeet.com/jobs/acme/A1","location":{"name":"Tel Aviv"}}];</script></html>`;

describe("comeet posting date", () => {
  it("never uses time_updated as the posting date", async () => {
    (politeFetchText as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(html);
    const [job] = await new ComeetAdapter().fetchJobs(src);
    expect(job.posted_at).toBeNull();
  });

  it("flags the row so the write path defaults posted_at from first_seen_at", async () => {
    (politeFetchText as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(html);
    const [job] = await new ComeetAdapter().fetchJobs(src);
    expect(job.posted_at_from_first_seen).toBe(true);
  });
});
