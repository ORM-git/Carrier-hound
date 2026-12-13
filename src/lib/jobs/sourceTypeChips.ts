import { parseSourceTypeParam, type SourceTypeValue } from "@/lib/jobs/sourceTypeParam";

/**
 * The Job Source chips, in one place. Four surfaces render them - the All Filters drawer, the phone filter sheet, the
 * phone video filters and the filter-bar popover - and they used to each carry their own array, which is how the
 * labels and the query drifted apart in the first place.
 *
 * Two chips, not three: the distinction a reader can act on is the employer's own posting versus a third party's copy.
 * Whether the employer posts on their own domain or on an ATS-hosted board is an implementation detail of their
 * hiring, not something a job seeker chooses between.
 */
export const SOURCE_TYPE_CHIPS: Array<{ value: "" | SourceTypeValue; label: string }> = [
  { value: "", label: "All sources" },
  { value: "employer", label: "Employer" },
  { value: "aggregators", label: "Aggregators" },
];

/**
 * A stored or linked value, normalised to the chip that now means it: a saved filter or an old URL carries `ats`,
 * `direct` or `aggregator`, and none of them may leave the control looking unselected.
 */
export function sourceTypeChipValue(raw: string | null | undefined): "" | SourceTypeValue {
  const parsed = parseSourceTypeParam(raw);
  return parsed.kind === "ok" ? parsed.value : "";
}
