import { describe, expect, it } from "vitest";
import { CANONICAL_CATEGORIES, resolveCategorySlug } from "@/lib/taxonomy";
import {
  EXTRA_CATEGORY_VALUES,
  JOB_FUNCTION_PANES,
  JOB_FUNCTION_VALUES,
  UNMAPPED_JOB_FUNCTION_GROUPS,
} from "@/lib/jobs/jobFunctions";

// 12 Dec: a category can exist in the taxonomy, be filterable by the API, and be impossible to pick - and
// nothing fails when that happens. The picker's rows come from JOB_FUNCTION_PANES, which drops every
// onboarding subgroup that has no SUBGROUP_FILTER_VALUE, so a new pane silently loses its rows. These
// assertions do not ask for the gap to be closed; they ask for it to be NAMED. A new slug, a new extra, or a
// newly dropped subgroup fails the test until someone writes down which side of the line it belongs on.

/** Taxonomy slugs no picker can submit today. Each one needs a reason and a decision, not silence. */
const UNREACHABLE_BY_PICKER: string[] = [
  // No pane and no extra: a label in JOB_FUNCTION_VALUE_LABELS, no row anywhere in the desktop picker. Reachable
  // by URL, and (for these) not from the phone drawer either, which carries its own list.
  "cyber-security",
  "data-analytics",
  "devops",
  "qa-testing",
  "writing",
  // Reachable from the phone drawer's own list, not from the desktop picker.
  "mobile-dev",
];

/** Onboarding subgroups the desktop picker drops because they have no filter value. */
const DROPPED_SUBGROUPS = [
  "Client Success",
  "Executive and Administrative",
  "Hardware & Embedded Systems",
  "Power & Systems",
  "Strategy & Management",
  "Technology Consulting",
];

const taxonomySlugs = CANONICAL_CATEGORIES.map((c) => c.slug).sort();
const pickerValues = new Set<string>([...JOB_FUNCTION_VALUES, ...EXTRA_CATEGORY_VALUES]);
const paneValues = new Set<string>(JOB_FUNCTION_PANES.flatMap((p) => p.groups.map((g) => g.value)));

describe("the category value sets", () => {
  it("every taxonomy slug is either offered by a picker or named as unreachable", () => {
    // A picker value may be a taxonomy alias ("engineering" -> software), so reachability is resolved, not compared.
    const reachable = new Set([...pickerValues].map((v) => resolveCategorySlug(v)).filter(Boolean) as string[]);
    const unreachable = taxonomySlugs.filter((s) => !reachable.has(s));
    expect(unreachable, "a new taxonomy slug needs a picker value or a line in UNREACHABLE_BY_PICKER").toEqual([...UNREACHABLE_BY_PICKER].sort());
  });

  it("every value a picker can submit resolves to a taxonomy slug", () => {
    const stray = [...pickerValues].filter((v) => !resolveCategorySlug(v)).sort();
    expect(stray, "a picker value the taxonomy cannot resolve is a 400 the reader can press").toEqual([]);
  });

  it("every dropped onboarding subgroup is named", () => {
    const dropped = UNMAPPED_JOB_FUNCTION_GROUPS.map((g) => g.subgroup).sort();
    expect(dropped, "a subgroup that loses its picker rows must be named in DROPPED_SUBGROUPS").toEqual([...DROPPED_SUBGROUPS].sort());
  });

  it("the panes carry no value the picker does not offer", () => {
    const orphaned = [...paneValues].filter((v) => !pickerValues.has(v)).sort();
    expect(orphaned).toEqual([]);
  });
});
