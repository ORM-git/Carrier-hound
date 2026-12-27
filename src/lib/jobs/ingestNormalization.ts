/**
 * Ingest-time columns for checklist #21 (annualized salary + estimate flags) and #27 (versioned skill
 * requirements). Columns come from docs/proposed/20261127_salary_normalization_and_skill_requirements.NOT_APPLIED.sql;
 * scripts/ingest.ts writes them only when they exist.
 */
import { normalizeSalary } from "../salary/normalize";
import { extractSkillRequirements, type SkillRequirements } from "./skillRequirements";
import { orderSalaryRange } from "./salaryRangeOrder";
import {
  normalizeEducationLanguageRequirements,
  type NormalizedEducationLanguageRequirements,
} from "./educationLanguageNormalization";

export interface IngestNormalizationInput {
  salary_min?: number | null;
  salary_max?: number | null;
  salary_period?: string | null;
  currency?: string | null;
  /** True only when the source itself stated the period. Adapters default salary_period to 'yearly'. */
  salary_period_stated?: boolean;
  description?: string | null;
  skills?: unknown;
}

export interface IngestNormalizationColumns {
  salary_annual_min: number | null;
  salary_annual_max: number | null;
  salary_period_inferred: boolean | null;
  salary_conversion_assumed: boolean | null;
  skill_requirements: SkillRequirements;
  skill_requirements_version: string;
}

export function ingestNormalizationColumns(job: IngestNormalizationInput): IngestNormalizationColumns {
  const hasSalary = job.salary_min != null || job.salary_max != null;
  const stated = job.salary_period_stated === true;
  const ordered = orderSalaryRange({ min: job.salary_min, max: job.salary_max });
  // An unstated period is never annualized: the stored salary_period may be an adapter default, and a default is not
  // evidence. What changes here is provenance: when a period is present but the source never stated it, the row says
  // so, and an audit can tell a published period from a defaulted one.
  const n = normalizeSalary({ min: ordered.min, max: ordered.max, currency: job.currency, period: stated ? job.salary_period : null });
  const assumedPeriod = hasSalary && !stated && job.salary_period != null;
  const conversionAssumed = assumedPeriod ? true : (n.annualMin !== null || n.annualMax !== null ? n.conversionAssumed : null);
  const skill_requirements = extractSkillRequirements({ description: job.description, skills: job.skills });
  return {
    salary_annual_min: n.annualMin,
    salary_annual_max: n.annualMax,
    salary_period_inferred: hasSalary ? !stated : null,
    salary_conversion_assumed: conversionAssumed,
    skill_requirements,
    skill_requirements_version: skill_requirements.extractorVersion,
  };
}

/**
 * Checklist #28 persistence slice: normalized education/language requirements (owner SQL 20261206e).
 * Compact by construction: the extractor reads headed bullets only, so no prose is duplicated.
 */
export function educationLanguageIngestColumns(job: {
  description?: string | null;
  source?: string | null;
  source_job_id?: string | number | null;
}): {
  education_language_requirements: NormalizedEducationLanguageRequirements;
  education_language_requirements_version: string;
} {
  const education_language_requirements = normalizeEducationLanguageRequirements({
    description: job.description,
    source: job.source ?? null,
    sourceRowId: job.source_job_id ?? null,
  });
  return {
    education_language_requirements,
    education_language_requirements_version: education_language_requirements.contractVersion,
  };
}
