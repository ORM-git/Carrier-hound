// One place that turns the score's parts into the reader's words.
//
// Why this file exists (owner, 12 Dec): the same number was being described in more than one place - the ring on the
// card, the bars in the detail, the one-line explanation - and every extra copy is a chance for the surface to say
// something the score does not. This is the only place a part gets a name. If a new surface needs different wording,
// add a projection here rather than a fourth copy of the phrasing.
//
// The card shows three parts and the detail shows five on purpose: a card answers "should I open this", the detail
// answers "why". Both read the same numbers, so they can never disagree.

export type MatchPartKey = "skills" | "experience" | "location" | "jobType" | "recency";

export interface MatchPart {
  key: MatchPartKey;
  /** The reader's words. Never the internal field name. */
  label: string;
  /** Whole percent of that part's own maximum, 0-100. */
  value: number;
}

/** The shape both the API's matchBreakdown and sharedDisplayBreakdown return. */
export interface MatchBreakdownLike {
  role: number;
  location: number;
  level: number;
  jobType: number;
  recency: number;
}

const LABELS: Record<MatchPartKey, string> = {
  skills: "Skills and role",
  experience: "Experience level",
  location: "Location",
  jobType: "Job type",
  recency: "Freshness",
};

/** The three a card shows, in reading order. */
export function cardMatchParts(b: MatchBreakdownLike | null | undefined): MatchPart[] | null {
  if (!b) return null;
  return [
    { key: "skills", label: LABELS.skills, value: clampPct(b.role) },
    { key: "experience", label: LABELS.experience, value: clampPct(b.level) },
    { key: "location", label: LABELS.location, value: clampPct(b.location) },
  ];
}

/** The five a detail view shows. */
export function detailMatchParts(b: MatchBreakdownLike | null | undefined): MatchPart[] | null {
  if (!b) return null;
  return [
    { key: "skills", label: LABELS.skills, value: clampPct(b.role) },
    { key: "experience", label: LABELS.experience, value: clampPct(b.level) },
    { key: "location", label: LABELS.location, value: clampPct(b.location) },
    { key: "jobType", label: LABELS.jobType, value: clampPct(b.jobType) },
    { key: "recency", label: LABELS.recency, value: clampPct(b.recency) },
  ];
}

/**
 * The one-line explanation a score has to be able to give: "skills and role 100%, experience level 100%, location off".
 * A part at zero reads "off" rather than "0%", because that is what it means to the reader.
 */
export function matchExplanation(parts: MatchPart[] | null | undefined): string {
  if (!parts || parts.length === 0) return "";
  return parts
    .map((p) => `${p.label.toLowerCase()} ${p.value === 0 ? "off" : `${p.value}%`}`)
    .join(", ");
}

function clampPct(v: number | null | undefined): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}
