/**
 * One answer to "can the reader actually take this remote job?".
 *
 * Moved here from service.ts (owner direction 13 Dec) because the scorer needs the same rule the
 * feed's worldwide filter uses: a row that says "Remote" is not automatically open to the reader.
 * Two definitions of remote eligibility would drift, and the scorer's copy would be the one nobody
 * checked. service.ts re-exports this so existing imports keep working.
 *
 * The four answers:
 *   worldwide          - explicitly open anywhere, or the feed marked it so
 *   country_restricted - the row names a geography (a country, a region, a US city like "Remote, Florida")
 *   unknown            - remote, but nothing says where it is open
 *   onsite             - not remote at all
 *
 * "unknown" is not "worldwide" and it is not "ineligible". Callers must not treat it as either.
 */
export function getJobRemoteEligibility(job: {
  remote?: boolean;
  remoteScope?: string;
  remoteEligibility?: string;
  remote_scope?: string;
  remote_eligibility?: string;
  location?: string;
}): "worldwide" | "country_restricted" | "unknown" | "onsite" {
  const loc = (job.location || "").toLowerCase();
  const scope = (job.remoteScope || job.remote_scope || "").toLowerCase();
  const elig = (job.remoteEligibility || job.remote_eligibility || "").toLowerCase();

  if (elig === "worldwide" || scope === "worldwide") return "worldwide";
  if (elig === "country_restricted" || scope === "country_restricted") return "country_restricted";

  if (!job.remote && !loc.includes("remote")) return "onsite";

  // A named geography anywhere in the location string means the remote is not open to everyone.
  // The city names are here because "Remote, Florida" and "Remote Toronto & Vancouver" are the rows
  // that reached the top of an India reader's feed while scoring full location credit.
  if (
    /\b(united states|u\.s\.|usa|remote - us|remote \(us\)|remote, us|uk|canada|india|germany|france|europe|emea|apac|australia|brazil|mexico|argentina|colombia|singapore|japan|netherlands|poland|spain|ireland|israel|dubai|uae|toronto|vancouver|new york|florida|texas|california|seattle|boston|austin|chicago|atlanta|denver|phoenix|london|berlin|paris|bangalore|bengaluru|hyderabad|pune|mumbai|chennai|delhi|noida|gurgaon|kolkata)\b/i.test(
      loc
    )
  ) {
    return "country_restricted";
  }

  if (/\b(worldwide|anywhere|global|work from anywhere|all timezones)\b/i.test(loc)) return "worldwide";
  return "unknown";
}
