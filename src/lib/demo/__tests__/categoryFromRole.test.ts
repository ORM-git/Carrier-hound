/**
 * Row 406: the category a reader's step-1 role implies.
 *
 * The feed's category has one durable home (the `cm_demo_category` cookie) and one writer (the demo's category step),
 * which the signup funnel never reaches. So the handoff derives one from the role the reader actually picked. These
 * cells pin the mapping and, just as importantly, the cases where it must return null so the caller falls back to the
 * product's stated default rather than inventing a category.
 */
import { describe, expect, it } from "vitest";
import { categoryForRole, categoryForRoles } from "../categoryFromRole";

describe("row 406: a role label maps to the category it means", () => {
  it("maps the onboarding step's own role picks", () => {
    expect(categoryForRole("Backend Engineer")).toBe("engineering");
    expect(categoryForRole("Registered Nurse")).toBe("healthcare");
    expect(categoryForRole("Warehouse Associate")).toBe("logistics");
    expect(categoryForRole("High School Teacher")).toBe("education");
  });

  it("maps a short pick carried by a longer term, and the other way round", () => {
    expect(categoryForRole("Nurse")).toBe("healthcare");
    expect(categoryForRole("Senior Backend Engineer, Payments")).toBe("engineering");
  });

  it("returns null when the role names nothing the lists know", () => {
    // The caller falls back to the default for these; a guess here would be a category the reader never picked.
    expect(categoryForRole("")).toBeNull();
    expect(categoryForRole("Chief of Staff")).toBeNull();
    expect(categoryForRole("Zookeeper")).toBeNull();
  });

  it("does not match inside a longer word", () => {
    // The reason those term lists are whole-word matched: "Christian" is not an hr job and "production" is not product.
    expect(categoryForRole("Christian Radio Host")).toBeNull();
    expect(categoryForRole("Production Line Operative")).toBeNull();
  });

  it("takes the first role that maps", () => {
    expect(categoryForRoles(["Chief of Staff", "Backend Engineer", "Registered Nurse"])).toBe("engineering");
    expect(categoryForRoles([])).toBeNull();
    expect(categoryForRoles(null)).toBeNull();
  });
});
