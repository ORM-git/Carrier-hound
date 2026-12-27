import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * The four rule groups from the 15 Dec measurement, one block each.
 *
 * The measurement: 200 active rows sampled across devops (50), marketing (40), design (30), sales (25), engineering
 * (25) and other (30), titles hand-checked against their stored category. 45 of the 170 rows in the five named
 * categories were wrong (26%), and 21 of the 30 in 'other' named a role that already has a category. The rows below
 * are the failures that came from a rule rather than from a stale stored value, plus the cases each fix must not
 * break. Counts are active rows in public.jobs on 15 Dec 09:52 IST (699,909 active).
 */
describe("15 Dec: the gaps that left real roles in 'other'", () => {
  it.each([
    // 571 active 'other' rows name an LPN or a medical assistant; the healthcare branch had lvn but not lpn.
    ["LPN", "healthcare"],
    ["Licensed Practical Nurse (LPN) - Night Shift", "healthcare"],
    // 2,485 active 'other' rows name a coach. School and sports coaching is an education role.
    ["Boys Basketball Coach", "education"],
    ["Head Coach - Women's Soccer", "education"],
    // 1,222 active 'other' rows are kitchen and hospitality crew; 'commis' and 'pastry' were not terms.
    ["Commis I - Pastry", "hospitality"],
    ["Commis Chef", "hospitality"],
    // 229 active 'other' rows are quality leadership; only "quality manager" was a term.
    ["Director of Quality", "qa-testing"],
    // 202 active 'other' rows are demand generation, the most standard marketing title there is.
    ["Sr. Demand Generation Manager", "marketing"],
    ["Demand Generation Specialist", "marketing"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  it.each([
    // a coach in a studio, a gym or a wellness business is not a school role
    ["Studio Coach - St Cloud, MN", "other"],
    ["Agile Coach", "other"],
    ["Sales Coach", "sales"],
    // an engineering or technical title that happens to say quality is not qa
    ["Quality Engineer, Platform Reliability", "devops"],
    // 'press' and 'media' only count without a technical role beside them
    ["Media Technician", "other"],
    ["Communications Engineer", "engineering"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });
});

describe("15 Dec: substring and role-word bugs", () => {
  it("does not read 'sales' inside 'Salesforce' as a sales role", () => {
    expect(detectCategory("Salesforce Lead Consultant")).not.toBe("sales");
    // a title that really is a sales role still matches the standalone word
    expect(detectCategory("Salesforce Sales Specialist")).toBe("sales");
    expect(detectCategory("Sales Manager")).toBe("sales");
  });

  it("gives an engineering title the engineering branch, not design", () => {
    // 187 active design rows carry a UI engineer or developer title
    expect(detectCategory("UI Engineer")).toBe("engineering");
    expect(detectCategory("UI Developer")).toBe("engineering");
    expect(detectCategory("Design Engineer")).toBe("engineering");
    // real design roles are untouched
    expect(detectCategory("UI/UX Designer")).toBe("design");
    expect(detectCategory("Senior Product Designer")).toBe("design");
    expect(detectCategory("Graphic Designer")).toBe("design");
  });

  it("does not let officer, coordinator, associate or intern make a community role marketing", () => {
    // a Community Services Officer is public safety; a People & Culture Coordinator is hr
    expect(detectCategory("COMMUNITY SERVICES OFFICER (PART TIME)")).not.toBe("marketing");
    expect(detectCategory("People & Culture Coordinator")).toBe("hr");
    // the real community roles still are marketing
    expect(detectCategory("Community Manager")).toBe("marketing");
    expect(detectCategory("Head of Community")).toBe("marketing");
    expect(detectCategory("Culture and Engagement Specialist")).toBe("marketing");
  });

  it("does not read a talent community as an hr job", () => {
    expect(detectCategory("Software Engineers - Join our Engineering Talent Community")).toBe("engineering");
    expect(detectCategory("Engineering Talent Community")).toBe("engineering");
    // a real hr role still is hr
    expect(detectCategory("Talent Acquisition Specialist")).toBe("hr");
  });
});

describe("15 Dec: a department tag does not decide a non-technical title", () => {
  it.each([
    // the four rows a hand-check of 40 tag-driven marketing rows produced: each had a marketing department and a
    // title that belongs somewhere else
    ["Physical Therapist", ["Marketing"], "healthcare"],
    ["Warehouse Worker", ["Marketing"], "logistics"],
    ["Paralegal", ["Marketing"], "legal"],
    ["Finance Officer/Sr. Finance Officer", ["Marketing"], "finance"],
    ["Account Executive, Commercial Sales", ["Marketing"], "sales"],
    ["Sr. Sales Development Representative", ["Marketing"], "sales"],
  ])("%s + department %s -> %s", (title, tags, expected) => {
    expect(detectCategory(title, tags)).toBe(expected);
  });

  it("still reads the marketing titles that needed vocabulary, not the tag", () => {
    // these were right all along and are right on their own title
    expect(detectCategory("KOL Manager")).toBe("marketing");
    expect(detectCategory("Affiliate Partnerships Manager")).toBe("marketing");
    expect(detectCategory("Communications Agent")).toBe("marketing");
    expect(detectCategory("Media Co-ordinator (12-month FTC)")).toBe("marketing");
    expect(detectCategory("Campaign Manager")).toBe("marketing");
  });
});

describe("15 Dec: the devops over-correction", () => {
  it("keeps systems administration in devops", () => {
    // 396 systems-administrator/sysadmin titles were sitting in 'other' after the 14 Dec tightening
    expect(detectCategory("Systems Administrator")).toBe("devops");
    expect(detectCategory("Senior System Administrator")).toBe("devops");
    expect(detectCategory("Sysadmin")).toBe("devops");
  });

  it("does not let a loose word plus a generic role word make a sales or clinical title devops", () => {
    expect(detectCategory("Cloud Sales Specialist (Portworx)")).toBe("sales");
    expect(detectCategory("Cloud Sales Specialist (Portworx)", ["Cloud"])).toBe("sales");
    expect(detectCategory("Platform Marketing Lead")).toBe("marketing");
    // the IT titles the loose-word rule exists for are untouched
    expect(detectCategory("Cloud Infrastructure Engineer")).toBe("devops");
    expect(detectCategory("Senior Platform Engineer")).toBe("devops");
  });
});

describe("15 Dec, follow-up: security is a discipline, not the English word 'security'", () => {
  it.each([
    // the three rows the 200-row re-measure lost to 'other', plus the class behind them
    ["Senior Regional Threat Intelligence Analyst", "devops"],
    ["Consultant/e Cybersécurité GRC - Défense & Sécurité", "devops"],
    ["Ingénieur(e) Sécurité WAF/ WEB - Cybersécurité", "devops"],
    ["Vulnerability Remediation SME", "devops"],
    ["GRC Analyst", "devops"],
    ["IAM Engineer", "devops"],
    ["Sicherheitsingenieur (m/w/d)", "devops"],
    ["Analista de Segurança da Informação", "devops"],
    ["Analista de Seguridad Informática", "devops"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  it("keeps a physical guard out of devops", () => {
    expect(detectCategory("Security Officer - SCR Operator")).not.toBe("devops");
    expect(detectCategory("Security Guard")).not.toBe("devops");
    expect(detectCategory("Loss Prevention Associate")).not.toBe("devops");
  });
});
