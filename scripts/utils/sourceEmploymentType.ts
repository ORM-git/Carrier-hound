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
