/** Only for dedicated structured employment-type fields, never descriptions or combined fields. */
import { mapEmploymentType, type CanonicalJobType } from '../../src/lib/jobs/employmentTypeMap';
import { detectJobType } from './sanitizer';

export function sourceEmploymentType(title: string, raw: unknown): CanonicalJobType {
  const stated = raw == null || (typeof raw === 'string' && raw.trim() === '') ? null : mapEmploymentType(raw).job_type;
  if (stated === 'internship') return 'internship';
  // A title that says Intern outranks a stated full-time, part-time, contract or other: internship is a
  // specialization sources routinely contradict, not a peer of the other types, so a stated type must not
  // silence a title. Measured 12 Dec 2026: 1,242 active rows were intern-titled and not marked internship
  // because the stated type won (bamboohr 387, lever 287, breezy 255, smartrecruiters 232, and the rest).
  // detectJobType is the whole-word test with the Internal/International scrub; it is the one implementation.
  if (detectJobType(title) === 'internship') return 'internship';
  return stated ?? detectJobType(title);
}

/** Map a dedicated field without treating missing, unsupported or conflicting data as a job type. */
export function observedEmploymentType(title: string, raw: unknown): CanonicalJobType | null {
  const values = Array.isArray(raw) ? raw : [raw];
  const types = new Set<CanonicalJobType>();
  for (const value of values) {
    const result = mapEmploymentType(value);
    // Even when stated verbatim, `job` and `other` do not establish an employment type.
    if (result.confidence !== 'fallback' && result.job_type !== 'job' && result.job_type !== 'other') types.add(result.job_type);
  }
  // Retain the existing title rule for a real internship, not a substring like "Internal".
  if (detectJobType(title) === 'internship') return 'internship';
  return types.size === 1 ? [...types][0] : null;
}

/** Some vendor fields are documented/observed codes rather than display labels. Do not guess numeric codes. */
export function employmentTypeCode(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw.map(employmentTypeCode);
  if (typeof raw !== 'string') return raw;
  switch (raw.trim().toLowerCase()) {
    case 'full_time': return 'full-time';
    case 'part_time': return 'part-time';
    default: return raw;
  }
}
