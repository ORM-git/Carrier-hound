// The five categories that had no role titles now offer pills, and every pill has to be a title the corpus really
// carries (owner, 13 Dec: "Jese iska roles araha he uss sab catagory ka b uska karoo"). The counts below are rows in
// `jobs_public` whose title matches the pill word-boundary, in that pill's own category, measured on the 681,276-row
// dump on 13 Dec. They are a snapshot, not a live query: the test's job is to stop a pill being added that nothing
// backs, not to police the count drifting by a few rows as jobs are ingested.
//
// Why a fixture rather than a database read: the test suite has no credentials, and a test that skips without them is
// how the classifier ended up untested in the first place. A number in the file can be checked by the next reader and
// it fails loudly when a pill is invented.
import { describe, expect, it } from "vitest";
import { JOB_FUNCTION_PANES, SHEET_TITLELESS_CATEGORY_VALUES, isTitlelessCategoryValue, jobFunctionLabel } from "../jobFunctions";
import { categoriesForRoles } from "@/lib/onboarding/roleCategories";

/** category -> role pill -> rows whose title matches it in that category. */
const EVIDENCE: Record<string, Record<string, number>> = {
  retail: {
    "Team Member": 1950,
    "Store Manager": 1655,
    "Assistant Store Manager": 744,
    "Deli Clerk": 1026,
    Cashier: 862,
    Merchandiser: 724,
    Stocker: 720,
    Shopper: 702,
    "Shift Leader": 577,
    "Shift Supervisor": 435,
    "Produce Clerk": 347,
    "Meat Cutter": 259,
    "Bakery Clerk": 259,
    "Crew Member": 257,
    "Retail Associate": 186,
  },
  hospitality: {
    Cook: 2187,
    "Line Cook": 622,
    "Prep Cook": 232,
    Server: 1190,
    Waiter: 184,
    Bartender: 571,
    Barista: 931,
    Host: 670,
    "Front Desk Associate": 196,
    Housekeeping: 652,
    Housekeeper: 450,
    Concierge: 321,
    "Sous Chef": 393,
    "Chef de Partie": 371,
    "Restaurant Manager": 260,
    "Travel Consultant": 241,
    "Event Coordinator": 143,
    Banquet: 137,
  },
  logistics: {
    Driver: 6807,
    "Truck Driver": 1324,
    "Delivery Driver": 1142,
    Dispatcher: 1116,
    "Freight Dispatcher": 903,
    "Warehouse Associate": 635,
    "Warehouse Worker": 67,
    "Warehouse Manager": 76,
    "Forklift Operator": 255,
    Shipping: 329,
    "Logistics Coordinator": 323,
    "Owner-Operator": 201,
    Courier: 103,
    Inventory: 87,
    "Supply Chain": 920,
  },
  "construction-trades": {
    "Maintenance Technician": 2410,
    "Service Technician": 2160,
    "Field Service Technician": 754,
    Superintendent: 1633,
    Electrician: 1045,
    "HVAC Technician": 131,
    Estimator: 947,
    Laborer: 712,
    Welder: 535,
    "Heavy Equipment Operator": 130,
    "Construction Project Manager": 479,
    Carpenter: 453,
    "Construction Manager": 337,
    "Maintenance Supervisor": 327,
    Plumber: 313,
    Painter: 295,
    Custodian: 274,
    Millwright: 119,
    Roofer: 57,
    Mason: 44,
  },
  education: {
    Teacher: 4846,
    Instructor: 3567,
    Tutor: 921,
    Professor: 349,
    Preschool: 336,
    "Substitute Teacher": 319,
    "Assistant Teacher": 299,
    "Special Education Teacher": 284,
    "Lead Teacher": 240,
    "Teaching Assistant": 182,
    Coach: 89,
    Curriculum: 66,
    Lecturer: 58,
    "School Counselor": 53,
    Principal: 26,
    Paraprofessional: 15,
  },
};

/** Pills in a category that nothing in the corpus backs. The one function the test and a future reader share. */
function rolesWithoutEvidence(category: string, roles: readonly string[]): string[] {
  const counts = EVIDENCE[category] ?? {};
  return roles.filter((role) => !(counts[role] > 0));
}

const paneRoles = (id: string): string[] => JOB_FUNCTION_PANES.find((p) => p.id === id)?.groups.flatMap((g) => g.roles) ?? [];

describe("the five categories that gained role titles", () => {
  it.each(Object.keys(EVIDENCE))("%s is a pane whose every pill a real title backs", (category) => {
    const roles = paneRoles(category);
    expect(roles.length).toBeGreaterThan(0);
    expect(rolesWithoutEvidence(category, roles)).toEqual([]);
  });

  it("offers no pill the picker does not carry, so the evidence cannot become a wish list", () => {
    for (const [category, counts] of Object.entries(EVIDENCE)) {
      const offered = new Set(paneRoles(category));
      for (const role of Object.keys(counts)) expect(offered.has(role), `${category}: ${role}`).toBe(true);
    }
  });

  it("a pill nobody can find fails the check - the guard bites", () => {
    // Without this, the rule above would pass just as happily on a list of plausible-sounding titles.
    expect(rolesWithoutEvidence("retail", ["Cashier", "Astronaut Wrangler"])).toEqual(["Astronaut Wrangler"]);
    expect(rolesWithoutEvidence("retail", ["Cashier"])).toEqual([]);
  });

  it("each pill's category is the one it is filed under, so picking a role ranks something", () => {
    for (const category of Object.keys(EVIDENCE)) {
      for (const role of paneRoles(category)) {
        expect(categoriesForRoles([role]), `${category}: ${role}`).toEqual([category]);
      }
    }
  });

  it("the picker still resolves every pill's category, which is what the pill submits", () => {
    for (const category of Object.keys(EVIDENCE)) {
      const pane = JOB_FUNCTION_PANES.find((p) => p.id === category)!;
      expect(pane.groups.map((g) => g.value)).toEqual([category]);
    }
  });
});

describe("the six categories stay category rows in the sheet", () => {
  it("are exactly the six the role list cannot express, each with a label", () => {
    // 14 Dec, owner: the sheet offers all six again. The five also have role accordions, but a reader who wants the
    // whole category should not have to pick a role that happens to map to it, and the guest drawer lists all six.
    expect([...SHEET_TITLELESS_CATEGORY_VALUES]).toEqual(["other", "education", "logistics", "construction-trades", "hospitality", "retail"]);
    for (const id of SHEET_TITLELESS_CATEGORY_VALUES) expect(jobFunctionLabel(id)).not.toBe(id);
    expect(jobFunctionLabel("other")).toBe("Other");
  });

  it("stays in the preference model's titleless set, so a saved Other preference is not deleted", () => {
    // Narrowing the model to the sheet's set would drop a saved category on the next save; the two sets differ on
    // purpose and this is the test that says so.
    expect(isTitlelessCategoryValue("other")).toBe(true);
    for (const id of ["retail", "hospitality", "logistics", "construction-trades", "education"]) {
      expect(isTitlelessCategoryValue(id)).toBe(true);
    }
  });
});
