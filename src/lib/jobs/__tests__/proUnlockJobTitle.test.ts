import { describe, expect, it } from "vitest";
import { proUnlockJobTitle } from "@/lib/jobs/proUnlockJobTitle";

// Row 254: the Similar jobs rail on a job detail listed a card titled "SW_ENGINEER". The feed cleans a title before it
// reaches a card (cleanJobTitle in the recommended and search routes, top10, radar and the ticker), but the Pro-unlock
// read - the path a job opened by direct link comes back through, and the pool the rail is built from - stripped markup
// and stopped there. One posting therefore had two titles depending on how the reader reached it.
//
// These cells pin the seam rather than the cleaner: the string below is the shape the scraper actually stores, and it
// has to come out of the unlock path looking like a role.
describe("proUnlockJobTitle (row 254)", () => {
  it("cleans the requisition string the unlock path used to print raw", () => {
    expect(proUnlockJobTitle("ECT2_Embedded-IoT-TestEngineer_Kadi")).toBe("Embedded IoT Test Engineer Kadi");
    expect(proUnlockJobTitle("<b>BGSW_SAP_Sr.FICO_Consultant</b>")).toBe("SAP Sr.FICO Consultant");
  });

  it("leaves a title that was already a title alone", () => {
    expect(proUnlockJobTitle("Senior Backend Engineer")).toBe("Senior Backend Engineer");
  });

  it("still falls back when the row carries no title", () => {
    expect(proUnlockJobTitle(null)).toBe("Untitled Position");
    expect(proUnlockJobTitle("")).toBe("Untitled Position");
  });
});
