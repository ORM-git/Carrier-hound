/**
 * Ingest-columns wiring for the employer identity / agency evidence contract (checklist #34).
 * Probe-gated on owner SQL 20261206f (jobs.employer_identity). The contract reads only declared
 * evidence: no adapter emits agency/direct_employer declarations today, so `agency` will be
 * `unknown` until one does, and employer identity comes from the source display name unless a
 * reviewed alias table is supplied. Name words, ATS provider and apply host are never read for it.
 */
import { employerIdentityEvidence, type EmployerIdentityEvidence } from "./employerIdentityEvidence";

export function employerIdentityIngestColumns(job: {
  company?: string | null;
  source?: string | null;
  source_type?: string | null;
  source_job_id?: string | number | null;
  apply_url?: string | null;
}): { employer_identity: EmployerIdentityEvidence; employer_identity_version: string } {
  let applyUrlHost: string | null = null;
  try {
    applyUrlHost = job.apply_url ? new URL(job.apply_url).hostname : null;
  } catch {
    applyUrlHost = null;
  }
  const employer_identity = employerIdentityEvidence({
    sourceDisplayName: job.company ?? null,
    source: job.source ?? null,
    sourceType: job.source_type ?? null,
    sourceRowId: job.source_job_id ?? null,
    applyUrlHost,
  });
  return { employer_identity, employer_identity_version: employer_identity.contractVersion };
}
