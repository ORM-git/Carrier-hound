/**
 * Isomorphic ATS/aggregator image-host policy (#795): logo images must come from the employer's own
 * domain, never from an ATS vendor, job board aggregator, or their CDNs. Extracted from logoResolver
 * so client components (CompanyLogo) can apply the same rule without pulling node:dns/undici.
 */

export const ATS_HOST_KEYWORDS = [
  "greenhouse.io",
  "lever.co",
  "ashbyhq.com",
  "recruitee.com",
  "smartrecruiters.com",
  "workable.com",
  "careerpuck.com",
  "rippling-ats.com",
  "rippling.com",
  "myworkdayjobs.com",
  "icims.com",
  "breezy.hr",
  "bamboohr.com",
  "jazz.co",
  "jazzhr.com",
  "ashbyprd.com",
  "google.com",
  "greenhouse.com",
  "imagedelivery.net",
  "cloudflare.net",
  "cloudflarestatus.com",
  "arbeitnow.com",
  "hiring.cafe",
  "indeed.com",
  "linkedin.com",
  "glassdoor.com",
  "ziprecruiter.com",
  "builtin.com",
  "wellfound.com",
  "angel.co",
  "visualwebsiteoptimizer.com",
  "typekit.net",
  "osano.com",
  "sng.link",
  "youtu.be",
  "youtube.com",
  // Job aggregators / remote-job boards: their apply/source URLs and icons are never a company's own.
  "remoteok.com",
  "remoteok.io",
  "weworkremotely.com",
  "remotive.com",
  "remotive.io",
  "himalayas.app",
  "jobicy.com",
  "workingnomads.com",
  "remote.co",
  "adzuna.com",
  "adzuna.co.uk",
  // Adzuna India: ingested country "in" (scripts/scraper/fetch_aggregators_and_india.py); redirect_url is www.adzuna.in
  "adzuna.in",
  // Arbeitnow family, observed live as company-logo sources on /jobs (12 Dec) and again on the deployed build
  // (.nl): the feed's own domain was being rendered as the employer's mark. Listed here for exactness, but the
  // family rule below is what covers the next TLD - .de, .in - without another screenshot to find it.
  "arbeitnow.ch",
  "arbeitnow.co.uk",
  "arbeitnow.nl",
  // Job boards the old CompanyLogo local list refused and this list did not: the consolidation ran both ways.
  // naukri.com was caught by companyLogo.test.tsx on the first keeper run, which is the argument for one list.
  "naukri.com",
  // Our own hosts and preview deployments: never an employer's mark.
  "careermonke.com",
  "netlify.app",
  "netlify.com",
  "localhost",
  "monster.com",
  "simplyhired.com",
  "dice.com",
  "jooble.org",
  "careerjet.com",
  "otta.com",
  "welcometothejungle.com",
  "levels.fyi",
  // Additional ATS vendors, their CDNs and hosted career sites
  "greenhouse-cdn.com",
  "myworkdaysite.com",
  "jobvite.com",
  "teamtailor.com",
  "teamtailor-cdn.com",
  "join.com",
  "jobs.personio.de",
  "jobs.personio.com",
  "pinpointhq.com",
  "applytojob.com",
  "taleo.net",
  "successfactors.com",
  "ultipro.com",
  "recruiting.paylocity.com",
  "paylocity.com", // the family, not just the recruiting subdomain: careers.paylocity.com is the same vendor
  // Lever's client-logo S3 bucket (observed host in the 2026-11-26 dry run). Exact bucket host only:
  // matching the bare "lever-client-logos." prefix would also block unrelated lookalike hosts.
  "lever-client-logos.s3.us-west-2.amazonaws.com",
  // Employer ATS platforms whose own host appeared as an employer "domain" on the live feed (13 Dec 2026).
  // Fifty of seventy-five cards on page 1 of /jobs rendered the Comeet platform favicon as the employer's
  // logo, because the job's apply URL was on comeet.com and the render-time fallback derived a domain from it.
  // The pilot that found these had rejected board hosts in its own rule; the product had no such list, which is
  // how the two disagreed and the product won. Every host below is a platform one employer posts through, never
  // an employer's own site, so a card for it gets a letter tile.
  "comeet.com",
  "oraclecloud.com", // Oracle Recruiting Cloud: <tenant>.fa.<region>.oraclecloud.com
  "careerplug.com",
  "keka.com",
  "greythr.com",
  "freshteam.com",
  "zohorecruit.com",
  "zohorecruit.eu",
  "zohorecruit.in",
  "zohopublic.com",
  "kula.ai",
  "gem.com",
  "eightfold.ai",
  "manatal.com",
  // Manatal hosts its boards on careers-page.com, which the vendor list did not cover: 400 companies and 27,205
  // active jobs reached it, and every one of them would have offered the platform's own mark as the employer's logo.
  // Found by deriving the host set from observed apply URLs (scripts/report-observed-apply-hosts.ts) rather than by
  // remembering it, which is the only way this class gets caught before a screenshot does.
  "careers-page.com",
  "softgarden.io",
  "recruiterbox.com",
  "darwinbox.in",
  "turbohire.co",
  "zwayam.com",
  "peoplehum.com",
  "jobscore.com",
  "catsone.com",
  "hireology.com",
  "brassring.com",
  "avature.net",
  "phenompeople.com",
  // careerpuck.com is a real, live vendor ("Puck", talent acquisition software) and belongs here. It is NOT a typo:
  // the earlier reading that called it one was wrong, and the evidence is that it serves a live product page.
  // careerplug.com was simply missing until the line above, which is the actual gap this list had.
  "careerpuck.com",
];



/** Hosts matched by base name rather than by enumerating every TLD. A job feed is one brand on many country
 * domains; listing them one at a time means the next one (arbeitnow.de, arbeitnow.in) reaches production and is
 * found on a screenshot. Any label of the host equal to the family matches, so www.arbeitnow.nl and
 * jobs.arbeitnow.co.uk are both covered. */
export const ATS_HOST_FAMILIES = ["arbeitnow"] as const;

/**
 * Returns true if hostname belongs to an ATS vendor, job board aggregator, or CDN.
 */
export function isAtsHost(host: string): boolean {
  const h = host.toLowerCase().trim().replace(/\.$/, "");
  if (ATS_HOST_KEYWORDS.some((k) => h === k || h.endsWith("." + k))) return true;
  const labels = h.split(".");
  return ATS_HOST_FAMILIES.some((family) => labels.includes(family));
}

/**
 * Returns true if a logo image URL is hosted on an ATS vendor, job aggregator, or their CDNs.
 * Logos must come from the company's own canonical domain or brand asset, never from a job board.
 * Unparseable URLs are treated as denied.
 */
export function isAtsImageUrl(url: string): boolean {
  const u = url.trim();
  // Same-origin self-hosted asset (e.g. /company-logos-static/x.png, /landing-companies/x.svg):
  // served from our own origin, never an ATS/aggregator host. Protocol-relative URLs (//host/x)
  // keep the deny-on-unparseable behaviour below.
  if (u.startsWith("/") && !u.startsWith("//")) return false;
  try {
    return isAtsHost(new URL(u).hostname);
  } catch {
    return true;
  }
}
