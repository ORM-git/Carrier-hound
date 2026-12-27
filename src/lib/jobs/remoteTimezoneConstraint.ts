/**
 * Row 19: remote timezone constraint, written beside eligible_countries at ingest. Evidence only: a constraint is
 * recorded when the posting states one in words (a UTC/GMT offset, a named zone such as PST, "within N hours of
 * <zone>", "overlap with <zone>"). Plain "Remote" yields null. Nothing is inferred from a country or company.
 * Column: remote_timezone_constraint jsonb (20261206q). Output shape is stable and versioned.
 */
export const REMOTE_TZ_VERSION = "row19-remote-tz-v1";

export interface RemoteTimezoneConstraint {
  version: typeof REMOTE_TZ_VERSION;
  /** Offsets in minutes from UTC the posting names, sorted, unique. */
  utc_offsets_minutes: number[];
  /** Named zones as the posting wrote them, normalized upper case (PST, CET, ...). */
  named_zones: string[];
  /** "within N hours of" tolerance, when stated. */
  within_hours: number | null;
  /** "overlap" wording present (partial working-hours overlap required). */
  overlap_required: boolean;
  /** The sentence fragments that were matched, for audit. */
  evidence: string[];
}

// Standard (non-DST) offsets. A named zone is recorded by name; the offset list only carries explicit UTC/GMT offsets
// and unambiguous abbreviations, so a DST ambiguity is never hidden.
const ABBR: Record<string, number> = {
  PST: -480, PDT: -420, MST: -420, MDT: -360, CST: -360, CDT: -300, EST: -300, EDT: -240,
  GMT: 0, UTC: 0, BST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, IST: 330, JST: 540, AEST: 600, AEDT: 660, SGT: 480,
};
// CST/IST/BST are ambiguous across the world: keep the name, but do not derive an offset from them.
const AMBIGUOUS = new Set(["CST", "IST", "BST"]);

const OFFSET_RE = /\b(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?\b/gi;
const ABBR_RE = new RegExp(`\\b(${Object.keys(ABBR).join("|")})\\b`, "g");
const WITHIN_RE = /\bwithin\s+(\d{1,2})\s*(?:hours?|hrs?)\s+(?:of|from)\b/i;
const OVERLAP_RE = /\b(?:overlap(?:ping)?|overlapping hours)\b/i;
// A zone abbreviation counts only in a sentence with one of these phrases. Bare "UTC", "GMT" or "based in" do not.
const CONTEXT_RE = /\b(?:time\s*zones?|timezones?|working hours|business hours|core hours|overlap(?:ping)?)\b/i;

export function extractRemoteTimezoneConstraint(job: { location?: unknown; description?: unknown }): RemoteTimezoneConstraint | null {
  const loc = typeof job.location === "string" ? job.location : "";
  const desc = typeof job.description === "string" ? job.description : "";
  const text = `${loc}\n${desc}`.slice(0, 60_000);
  if (!text.trim()) return null;

  const offsets = new Set<number>();
  const zones = new Set<string>();
  const evidence: string[] = [];

  for (const m of Array.from(text.matchAll(OFFSET_RE))) {
    const mins = Number(m[2]) * 60 + Number(m[3] || 0);
    if (Number(m[2]) > 14 || Number(m[3] || 0) > 59) continue;
    offsets.add((m[1] === "-" ? -1 : 1) * mins);
    evidence.push(m[0].trim());
  }

  // Abbreviations count only inside a sentence that is about time zones or hours, so "IST" in a name or "EST" in "est." never matches.
  for (const sentence of text.split(/(?<=[.!?\n])\s+/)) {
    if (!CONTEXT_RE.test(sentence)) continue;
    // An explicit offset (UTC+1) is already handled above; strip it so its UTC/GMT prefix is not read as a zone.
    const bare = sentence.replace(OFFSET_RE, " ");
    for (const m of Array.from(bare.matchAll(ABBR_RE))) {
      zones.add(m[1]);
      if (!AMBIGUOUS.has(m[1])) offsets.add(ABBR[m[1]]);
      evidence.push(`${m[1]} (${sentence.trim().slice(0, 80)})`);
    }
  }

  const within = WITHIN_RE.exec(text);
  const overlap = OVERLAP_RE.test(text);
  const hasTz = offsets.size > 0 || zones.size > 0;
  // "within N hours of" or "overlap" alone is not a timezone statement; it must come with a zone or offset.
  if (!hasTz) return null;

  return {
    version: REMOTE_TZ_VERSION,
    utc_offsets_minutes: Array.from(offsets).sort((a, b) => a - b),
    named_zones: Array.from(zones).sort(),
    within_hours: within ? Number(within[1]) : null,
    overlap_required: overlap,
    evidence: evidence.slice(0, 6),
  };
}

export function remoteTimezoneIngestColumns(job: { location?: unknown; description?: unknown; remote?: boolean | null; remote_scope?: string | null }): Record<string, unknown> {
  const remote = job.remote_scope ? job.remote_scope === "remote" : !!job.remote;
  return { remote_timezone_constraint: remote ? extractRemoteTimezoneConstraint(job) : null };
}
