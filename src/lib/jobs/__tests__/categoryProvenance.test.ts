import { describe, expect, it } from "vitest";
import { CATEGORY_MODEL_VERSION, classifyCategory, detectCategory } from "../../../../scripts/utils/sanitizer";
import { stampCategoryProvenance } from "../../../../scripts/utils/canonicalJobWrite";

/**
 * Two gaps this pins shut.
 *
 * 1. A category with no provenance cannot be audited. On 14 Dec, `jobs.category_source` and
 *    `category_model_version` were null on all 689,468 active rows, so "why is this row devops" could only be answered
 *    by re-reading the rule text and guessing. Every classification now carries the source and the rules version.
 *
 * 2. A department tag could create a devops role on its own. Every ATS adapter feeds the source's department into the
 *    classifier as a tag, so a team called "Cloud" turned "Staff Instrumentation & Controls Engineer, Deployment" into
 *    devops on the word "engineer". 2,391 of the 21,170 active devops rows carry no devops word in their own title.
 */

describe("category provenance", () => {
  it("records the rules version and the rules as the source", () => {
    const c = classifyCategory("Senior Platform Engineer", ["Platform"]);
    expect(c.category).toBe("devops");
    expect(c.category_source).toBe("rules");
    expect(c.category_model_version).toBe(CATEGORY_MODEL_VERSION);
    expect(CATEGORY_MODEL_VERSION.length).toBeGreaterThan(0);
  });

  it("says the board labelled it when the board labelled it", () => {
    // A source-labelled category is not the classifier's opinion, and the column has to say so.
    const c = classifyCategory("Warehouse Operative", [], "logistics");
    expect(c.category).toBe("logistics");
    expect(c.category_source).toBe("source");
    expect(c.category_model_version).toBe(CATEGORY_MODEL_VERSION);
  });

  it("treats an empty source category as no source category", () => {
    const c = classifyCategory("Senior Platform Engineer", [], "   ");
    expect(c.category).toBe("devops");
    expect(c.category_source).toBe("rules");
  });

  it("stamps a row the rules reproduce as rules, and one they do not as unattributed", () => {
    const rows = [
      { title: "Senior Platform Engineer", category: "devops" },
      { title: "Inventory & Inbound Supply Planner", category: "devops" },
      { title: "Cost Manager", category: "devops", category_source: "source" },
    ];
    const stamped = stampCategoryProvenance(rows as any);
    expect(stamped[0].category_source).toBe("rules");
    expect(stamped[1].category_source).toBe("unattributed");
    // An adapter that already stated where it got the category keeps its answer.
    expect(stamped[2].category_source).toBe("source");
    for (const r of stamped) expect(r.category_model_version).toBe(CATEGORY_MODEL_VERSION);
  });

  it("leaves a row with no category alone", () => {
    const rows = [{ title: "Anything" }];
    const stamped = stampCategoryProvenance(rows as any);
    expect(stamped[0].category_source).toBeUndefined();
    expect(stamped[0].category_model_version).toBeUndefined();
  });
});

describe("a department tag cannot create a devops role by itself", () => {
  it.each([
    ["Inventory & Inbound Supply Planner", "Cloud"],
    ["Cost Manager", "Cloud"],
    ["Staff Instrumentation & Controls Engineer, Deployment", "Cloud"],
    ["Core Banking Specialist", "Cloud Platform"],
    ["Data Engineer", "Cloud Platform"],
  ])("%s in a %s department is not devops", (title, department) => {
    expect(detectCategory(title, [department])).not.toBe("devops");
  });

  it.each([
    // the tag confirms a role the title already names an IT object for
    ["Kubernetes Administrator", "Cloud", "devops"],
    ["Senior Linux Systems Engineer", "Platform", "devops"],
    // and a title that names the loose word itself still needs only a role word
    ["Platform Engineer", "", "devops"],
  ])("%s in a %s department is devops", (title, department, expected) => {
    expect(detectCategory(title, department ? [department] : [])).toBe(expected);
  });
});
