import { describe, expect, it, vi } from "vitest";

// The city for a country-only PrimaryLocation lives in workLocation, and Oracle only returns that field
// when the request asks for it: on the live Nokia tenant (fa-evmr-saasfaprod1, site CX_1, 2026-12-13) the
// field is absent without the expand and present on all 100 sampled rows with it. So the expand string is
// load-bearing, and deleting it from the URL must fail a test rather than quietly emptying every city.
const calls = vi.hoisted(() => ({ urls: [] as string[] }));

vi.mock("../../../../scripts/utils/polite-fetch", () => ({
  politeFetchJson: async (url: string) => {
    calls.urls.push(url);
    if (url.includes("recruitingCEJobRequisitions")) {
      return {
        items: [
          {
            TotalJobsCount: 1,
            requisitionList: [
              {
                Id: "1",
                Title: "Technical Writer",
                PrimaryLocation: "India",
                workLocation: [{ TownOrCity: "Bangalore" }],
              },
            ],
          },
        ],
      };
    }
    return { ExternalDescriptionStr: "body" };
  },
}));

describe("oracle requisition fetch", () => {
  it("asks for requisitionList.workLocation in expand", async () => {
    const { OracleCloudAdapter } = await import("../../../../scripts/adapters/oracle");
    const adapter = new OracleCloudAdapter();
    await adapter
      .fetchJobs(
        { name: "Nokia (Oracle)", target: "fa-evmr-saasfaprod1.oraclecloud.com:CX_1" } as never,
        { now: Date.now, report: { pages: [] } } as never
      )
      .catch(() => undefined); // the point of this test is the request, not the mapping that follows it
    const listCall = calls.urls.find((u) => u.includes("recruitingCEJobRequisitions"));
    expect(listCall).toBeTruthy();
    expect(listCall).toContain("expand=requisitionList.secondaryLocations,requisitionList.workLocation");
  });
});
