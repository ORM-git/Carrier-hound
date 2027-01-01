import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

const cat = (title: string) => detectCategory(title, []);

describe("ambiguous tail: the domain token decides, never the generic role noun", () => {
  it("places titles whose token names a domain by itself", () => {
    expect(cat("Treasury Associate")).toBe("finance");
    expect(cat("FinCrime Investigator - AML Investigations")).toBe("finance");
    expect(cat("Nachhilfelehrer in Feldkirch")).toBe("education");
    expect(cat("Orthopedist")).toBe("healthcare");
    expect(cat("Event Staff")).toBe("hospitality");
    expect(cat("Shift Lead - Sports")).toBe("retail");
    expect(cat("Senior Sailpoint")).toBe("engineering");
    expect(cat("Tech Lead, Android Core Product - El Paso, TX, USA")).toBe("engineering");
  });

  it("does not move a title on a generic role noun alone", () => {
    expect(cat("Assistant General Manager")).toBe("other");
    expect(cat("Senior Consultant")).toBe("other");
    // both are pre-existing behaviour, not this block: asserted here so a future widening of the token list cannot
    // quietly change them
    expect(cat("Maintenance Technician")).toBe("construction-trades");
    expect(cat("Team Lead")).toBe("other");
    expect(cat("Chargé (H/F)")).toBe("other");
  });

  it("keeps the generic lead word away from a non-software lead", () => {
    expect(cat("Technical Lead - HVAC Maintenance")).toBe("construction-trades");
    expect(cat("Team Lead, Warehouse Operations")).toBe("logistics");
  });
});
