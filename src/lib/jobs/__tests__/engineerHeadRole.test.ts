import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * "engineer" in the title is not enough: a Legal Solutions Engineer is a legal role and a Customer Success
 * Engineer is support. Phrase-based, and bidirectional on purpose - the must-stay cases are the ones a domain-word
 * exclusion would have broken, and Sales/Solutions Engineer are a decision recorded here so nobody "fixes" them.
 */
describe("a non-engineering head role keeps its own category", () => {
  it("sends legal engineering titles to legal, not to engineering and not to other", () => {
    expect(detectCategory("Legal Solutions Engineer")).toBe("legal");
    expect(detectCategory("Legal Engineer, Asset Management & Private Equity")).toBe("legal");
    expect(detectCategory("Director of Legal Engineering, Dubai")).toBe("legal");
  });

  it("sends customer success, customer and support engineering titles to customer-support", () => {
    expect(detectCategory("Customer Success Engineer")).toBe("customer-support");
    expect(detectCategory("Senior Customer Success Engineer - West (California)")).toBe("customer-support");
    expect(detectCategory("Customer Engineering Specialist - Network Services")).toBe("customer-support");
    expect(detectCategory("Manager, Support Engineering (AMER)")).toBe("customer-support");
  });

  it("sends support-engineering titles with a support head noun to customer-support", () => {
    // 1,489 rows sat in engineering and not one was in customer-support: a branch that never reached a class of
    // titles it clearly owns is a gap, not a judgement. The head noun decides it.
    expect(detectCategory("Technical Support Engineer")).toBe("customer-support");
    expect(detectCategory("Product Support Engineer, Altius")).toBe("customer-support");
    expect(detectCategory("Desktop Support Engineer")).toBe("customer-support");
    expect(detectCategory("Customer Support Engineer")).toBe("customer-support");
  });

  it("keeps the bare and infrastructure support titles in engineering, as decided", () => {
    // Someone will find these in engineering and call it a bug. It is a decision: the head noun is not a support
    // function, and evicting a real technical role costs a reader a job they never see.
    expect(detectCategory("Support Engineer")).toBe("engineering");
    expect(detectCategory("InfraOps Support Engineer, Operations Management Center (OMC)")).toBe("engineering");
    expect(detectCategory("Field Support Engineer")).toBe("engineering");
  });

  it("keeps real engineers that carry a domain word", () => {
    expect(detectCategory("Senior Software Engineer - Finance & Compliance")).toBe("engineering");
    expect(detectCategory("Mechanical Engineering Manager")).toBe("engineering");
    expect(detectCategory("Electrical Engineering Manager")).toBe("engineering");
    expect(detectCategory("Maintenance Engineering")).toBe("engineering");
  });

  it("keeps Sales Engineer and Solutions Engineer in engineering, as decided", () => {
    // Sales Engineer was already sales before this change (the sales branch runs earlier) and stays there: the
    // decision was that the exclusion list must not claim it, not that its category changes.
    expect(detectCategory("Sales Engineer")).toBe("sales");
    expect(detectCategory("Solutions Engineer, Embedded Finance")).toBe("engineering");
  });
});
