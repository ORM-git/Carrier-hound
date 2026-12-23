/**
 * The field group the extraction pass writes, and the one readers filter on.
 *
 * One source of truth, because the two drifted apart once already: the worker built its group as
 * `job-${EXTRACTION_CONTRACT_VERSION}` while the contract name already reads `job-extraction-v1`, so a full run wrote 51
 * rows under `job-job-extraction-v1` - a group no reader has ever asked for, invisible to the coverage count and to
 * anything else filtering on the contract name. Measured on the live database, 23 Dec 2026: 51 rows doubled, 44 correct.
 *
 * The contract name IS the group. `isExtractionFieldGroup` also rejects a doubled prefix explicitly, so if someone later
 * adds a `job-` prefix to a value that already carries one, a test fails instead of a run quietly writing orphans.
 */
import { EXTRACTION_CONTRACT_VERSION } from "./contract";

export const EXTRACTION_FIELD_GROUP = EXTRACTION_CONTRACT_VERSION;

export function isExtractionFieldGroup(value: unknown): boolean {
  return typeof value === "string" && value === EXTRACTION_FIELD_GROUP && !value.startsWith("job-job-");
}
