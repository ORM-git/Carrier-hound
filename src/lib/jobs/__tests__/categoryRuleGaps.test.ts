import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * Seven role families the rules could not name (13 Dec).
 *
 * Measured over all 681,276 active rows, not a sample: these titles were stored in the wrong category because no
 * branch matched the words they use, and the pass that fills 'other' cannot help them - they were never in 'other'.
 * Each rule below is pinned with the rows it exists for and with the rows it must not take, because every one of
 * these phrases has a false friend that the guard was added for after reading the movements by hand:
 *
 *   - "recruitment" is also Patient / Donor / Investor Recruitment (healthcare, sales) and the ATS phrase
 *     "(Ongoing Recruitment)", which is a posting label, not a job;
 *   - "program director" is also a school, faculty or counseling program director, which is education;
 *   - "quality inspector / QC" is also construction, welding, HVAC and NDT inspection, which is construction-trades.
 *
 * Movement measured with the rules in place: 6,854 rows change category, 4,768 of them out of 'other'
 * (finance 2,599, qa-testing 1,497, hr 320, program-management 194, sales 158) and 1,446 from engineering to devops.
 */
describe("the seven rule gaps", () => {
  const cases: Array<[string, string]> = [
    // 1. SDR: the rule knew "bdr" only.
    ["SDR", "sales"],
    ["Expansion SDR - XDR", "sales"],
    ["Enterprise SDR - US", "sales"],
    ["Manager, SDR", "sales"],
    // 2. finance words: FP&A, tax, credit, collections were not in the branch at all.
    ["Senior FP&A Analyst", "finance"],
    ["Director, FP&A - Revenue & GTM", "finance"],
    ["Tax Manager", "finance"],
    ["Corporate International Tax Senior Manager", "finance"],
    ["Head of Global Credit Risk", "finance"],
    ["Senior Collections Advisor", "finance"],
    // 3. recruitment (the rule matched "recruiting" and "recruiter", never "recruitment").
    ["Head of Recruitment at Private Equity Insights", "hr"],
    ["Recruitment Lead (Vietnam)", "hr"],
    ["Automotive Trade Recruitment Consultant", "hr"],
    // 4. quality supervisor / officer / QC inspector (the rule knew "qa" and "quality assurance").
    ["Quality Supervisor - Filling (weekend AM)", "qa-testing"],
    ["Quality Officer", "qa-testing"],
    ["QC Manager", "qa-testing"],
    ["Senior Quality Inspector", "qa-testing"],
    // 5. program director / project planner.
    ["Program Director", "program-management"],
    ["Programme Director", "program-management"],
    ["Project Planner", "program-management"],
    ["Program Director - Hypersonic Vehicle", "program-management"],
    // 6. site reliability spelled out (the rule knew the acronym SRE).
    ["Site Reliability Engineer", "devops"],
    ["Senior Site Reliability Engineer - Tampa (Hybrid)", "devops"],
    ["Engineering Manager - Site Reliability (x/f/m)", "devops"],
    // 7. network engineer.
    ["Network Engineer", "devops"],
    ["Senior Lead Network Engineer", "devops"],
    ["Senior Systems and Network Engineer", "devops"],
  ];
  it.each(cases)("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });
});

describe("the false friends each guard exists for", () => {
  it.each([
    // patient / donor / investor recruitment is not HR. Where these land is a separate question; the rule's job is
    // only to not call them HR.
    "Patient Recruitment Specialist",
    "Associate Director, Patient Recruitment and Engagement Lead",
    "Donor Recruitment Representative",
    "Investor Recruitment Manager",
    // "(Ongoing Recruitment)" is a posting label, not a role
    "Research Manager (Ongoing Recruitment)",
    "Account Director (Open Recruitment)",
  ])("%s is not hr", (title) => {
    expect(detectCategory(title)).not.toBe("hr");
  });

  it("an education program director stays education", () => {
    // A school's program director is not a delivery program manager. The education branch runs after
    // program-management, so the guard has to sit inside the program-management rule itself.
    expect(detectCategory("School Program Director")).not.toBe("program-management");
    expect(detectCategory("Early Childhood Services Program Director")).not.toBe("program-management");
    expect(detectCategory("Counseling (MA Program) - Program Director/Full-time Faculty")).not.toBe("program-management");
  });

  it("a construction QC inspector stays construction-trades", () => {
    expect(detectCategory("Construction Quality Manager")).toBe("construction-trades");
    expect(detectCategory("Quality Inspector (Welding)")).toBe("construction-trades");
    expect(detectCategory("Federal Construction Quality Control Manager")).toBe("construction-trades");
  });

  it("a label inside a parenthetical does not decide the category, and does not take the discipline with it", () => {
    // 26 Dec 2026. An event label is dropped whole: deleting only the word "Event" would leave "Recruitment" deciding
    // the row, which is the defect. A work-model or shift label is deleted word by word and the rest of the
    // parenthetical is kept, because a mixed parenthetical carries the discipline the row belongs to.
    expect(detectCategory("Customer Success Manager (Recruitment Event)")).toBe("customer-support");
    expect(detectCategory("Quality Inspector (Remote, Welding)")).toBe("construction-trades");
    expect(detectCategory("Project Lead (Silicon Engineering, Remote)")).toBe("engineering");
    expect(detectCategory("Quality Inspector (Welding)")).toBe("construction-trades");
    // 26 Dec 2026, second pass: the event branch dropped the whole parenthetical, so a discipline sitting beside an
    // event or gender label went with it. Every label is now deleted from inside the parenthetical and the rest kept.
    expect(detectCategory("Quality Inspector (Welding, Recruitment Event)")).toBe("construction-trades");
    expect(detectCategory("Quality Inspector (Welding, m/f/d)")).toBe("construction-trades");
    expect(detectCategory("Project Lead (Silicon Engineering, Job Fair)")).toBe("engineering");
  });

  it("records that a real recruitment role keeps hr when an event label is present", () => {
    // This pins the current answer; it does not guard the label stripping, and it cannot. Both paths reach hr - with
    // the label dropped the title reads "Recruitment Manager", with it kept "(Recruitment Event)" is itself an hr
    // word - so no change to the stripping makes this cell fail. Four mutations tried (removing the recruitment-event
    // alternation, broadening the phrase list, stripping the whole title, dropping "recruitment" from the hr keyword
    // list) all leave it green. The cell that does bite on that is the "Customer Success Manager (Recruitment Event)"
    // assertion above; lean on that one, and read this one as a record of the answer rather than as protection.
    expect(detectCategory("Recruitment Manager (Recruitment Event)")).toBe("hr");
  });

  it("a taxi driver is not a tax role", () => {
    // \btax\b is a whole word for exactly this reason.
    expect(detectCategory("Taxi Driver")).not.toBe("finance");
  });
});

describe("branches that already answered keep their answer", () => {
  it.each([
    ["Senior Software Engineer", "engineering"],
    ["DevOps Engineer", "devops"],
    ["Product Manager", "product"],
    ["Data Analyst", "data"],
    ["Registered Nurse", "healthcare"],
    ["Account Executive", "sales"],
    ["Sales Engineer", "sales"],
    ["Warehouse Associate", "logistics"],
    ["Teacher", "education"],
    ["Chef de Partie", "hospitality"],
    ["Security Officer", "other"],
    // CISO answering 'other' is the security-guard exclusion reaching a title that is not a guard - a separate
    // defect from these seven rules, left exactly as it was so this PR changes only what it says it changes.
    ["Chief Information Security Officer (CISO)", "other"],
    ["Registered Behavior Technician (RBT)", "healthcare"],
    ["Personal Trainer", "other"],
    ["Manager", "other"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });
});
