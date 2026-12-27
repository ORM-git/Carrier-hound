import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * 'cloud', 'platform' and 'infrastructure' on their own are not DevOps. Each of them appears in sales, marketing,
 * legal, product and clinical titles, and the classifier read them as the role: "Cloud Sales Executive" was devops,
 * and so was every "St. Cloud, Minnesota" clinical posting. These cases pin both sides of the rule that replaced
 * that - the word needs a technical role or an IT object beside it - using real titles from the corpus that the
 * dry run measured (jobs_public, 56,308 active rows in devops/data/design/product, 14 Dec).
 */
describe("devops: a loose word needs a technical signal beside it", () => {
  it.each([
    // sales, marketing, finance: the word was the only reason these were devops
    ["Cloud Sales Executive", "sales"],
    ["Platform Marketing Lead", "marketing"],
    // 15 Dec: 'sales' inside "Salesforce" used to answer this one; the product name is not a sales role and the
    // title names no other discipline, so it is 'other' now.
    ["Head of Salesforce and Client Engagement Platforms", "other"],
    ["Cloud Bookkeeping Manager", "finance"],
    // legal and civil infrastructure: 'infrastructure' means roads, water and power here, not servers
    ["Director, Legal Counsel - Critical Infrastructure", "legal"],
    ["Strategic Advisor – Bridges and Transportation Infrastructure", "other"],
    ["Infrastructure Partner Manager, DCSS", "other"],
    // a place name, not a technology
    ["Studio Coach - St Cloud, MN", "other"],
    // product roles that name a platform: the word 'technical' does not make a product manager a DevOps engineer
    ["Technical Product Manager, Platform", "product"],
    ["Staff Product Manager, Compute Platform", "product"],
    ["Senior Product Manager (Platform & Developer Experience)", "product"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  it.each([
    // a technical role word beside the loose word
    ["Senior Platform Engineer", "devops"],
    ["Platform Engineer", "devops"],
    ["Cloud Infrastructure Engineer", "devops"],
    ["Cloud Solution Architect", "devops"],
    ["Platform Support Engineer", "devops"],
    ["Cloud Operations Engineer", "devops"],
    ["Infrastructure Automation Engineer", "devops"],
    ["Platform Reliability Engineer", "devops"],
    // an IT object beside the loose word, with no role word at all
    ["Head of Compute Infrastructure", "devops"],
    ["Member of Technical Staff - Infrastructure", "devops"],
    ["IT Infrastructure Intern - Summer 2027", "devops"],
    ["Oracle DBA - Performance, OCI & Multicloud", "devops"],
    ["Cloud Security Architect", "devops"],
    // the role words themselves are unchanged: these never needed the loose word
    ["DevOps Engineer", "devops"],
    ["Senior Site Reliability Engineer", "devops"],
    ["Network Engineer", "devops"],
    ["Security Engineer", "devops"],
    ["Platform / DevOps Engineer", "devops"],
    ["Platform Engineering Manager", "devops"],
    // a data-center facility role still reaches the data-center rule before this one
    ["Data Center Technician", "operations"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  it("does not read a loose word as devops on its own", () => {
    const loose = ["cloud", "platform", "infrastructure"];
    const bare = loose.map((word) => `${word[0].toUpperCase()}${word.slice(1)} Coordinator`);
    for (const title of bare) {
      expect(detectCategory(title)).not.toBe("devops");
    }
  });
});
