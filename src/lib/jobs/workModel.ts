/**
 * Work-model label from remote_scope (remote / worldwide / hybrid / onsite / any / a regional scope)
 * with the remote flag and location as fallbacks. Hybrid is checked first so it is never shown as On-site.
 * Null when nothing states a work model: "not remote" is not evidence of on-site, so the row is left out.
 */
/** `remote` is nullable on the rows these are read from (a database flag), and both functions only test it for truth:
 *  a null reads as "not stated", which is what the label already does with a missing flag. */
export function workModelLabel(job: { remote?: boolean | null; remoteScope?: string | null; location?: string | null }): "Remote" | "Hybrid" | "On-site" | "Flexible" | null {
  const scope = (job.remoteScope || "").trim().toLowerCase();
  const location = (job.location || "").toLowerCase();
  if (scope === "hybrid" || /\bhybrid\b/.test(location)) return "Hybrid";
  if (scope === "onsite" || scope === "on-site" || scope === "on_site") return "On-site";
  if (scope === "any") return "Flexible";
  if (job.remote || scope === "remote" || scope === "worldwide") return "Remote";
  if (/\bon[\s_-]?site\b/.test(location)) return "On-site";
  return null;
}

/** Compare only visible labels. Never discard a city, regional restriction or additional locations. */
export function isDuplicateWorkModelLocation(location: string | null | undefined, mode: string | null, extraLocations = 0): boolean {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  return extraLocations === 0 && !!mode && !!location?.trim() && normalize(location) === normalize(mode);
}

export function workModelDetailLabel(job: { remote?: boolean | null; remoteScope?: string | null; location?: string | null }): string | null {
  const mode = workModelLabel(job);
  if (!mode) return null;
  const scope = job.remoteScope?.trim();
  return scope && !["remote", "hybrid", "onsite", "on-site", "on_site", "any"].includes(scope.toLowerCase()) ? `${mode} (${scope})` : mode;
}
