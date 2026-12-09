import { parseExperienceLevels } from "@/lib/jobs/experienceLevels";

/**
 * Level + Experience combinations that can never return a row, so the search route answers an empty page without
 * a database call (the same empty answer the query would give, found in 15 s on the slow path instead).
 *
 * The legacy `experience` param is a title filter (see the search route): the mid bucket (3-5 / mid) and the entry
 * bucket (1-3 / entry / junior / intern) both EXCLUDE titles with senior, sr., staff, principal or lead. The Level
 * facet "senior" requires a senior or sr. title and "lead" requires a staff, principal or lead title. So an
 * experience bucket of mid or entry with a Level selection made only of senior and/or lead has no possible match.
 * The bucket is decided in the same order as the route's branches. Every other combination returns false (unchanged).
 */
export type ExperienceBucket = "lead" | "mid" | "entry" | "senior" | null;

export function experienceBucket(experienceParam: string | null | undefined): ExperienceBucket {
  const raw = (experienceParam ?? "").trim().toLowerCase();
  if (!raw || raw === "all" || raw === "all experience") return null;
  if (raw.includes("8") || raw.includes("lead") || raw.includes("staff") || raw.includes("principal")) return "lead";
  if (raw.includes("3-5") || raw.includes("3 to 5") || raw.includes("mid")) return "mid";
  if (raw.includes("1-3") || raw.includes("1 to 3") || raw.includes("entry") || raw.includes("junior") || raw.includes("intern")) return "entry";
  if (raw.includes("5") || raw.includes("senior") || raw.includes("sr")) return "senior";
  return null;
}

export function isContradictoryLevelExperience(levelParam: string | null | undefined, experienceParam: string | null | undefined): boolean {
  const bucket = experienceBucket(experienceParam);
  if (bucket !== "mid" && bucket !== "entry") return false;
  const levels = parseExperienceLevels(levelParam);
  return levels.length > 0 && levels.every((l) => l === "senior" || l === "lead");
}
