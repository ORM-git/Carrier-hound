/**
 * src/lib/companies/domainNormalization.ts
 *
 * One place that turns a candidate host into the domain we are willing to store as an employer's
 * own domain. Two corrections that keep coming up when a domain is recovered from a page rather
 * than read from a field:
 *
 * 1. A page can link a platform host rather than the employer's site. A Notion page, a Webflow site
 *    or a Shopify store is not a company domain, and storing one puts the wrong link behind a logo.
 * 2. A page usually links a subdomain of the right company: careers., jobs., blog., privacy. Those
 *    identify the employer but are not the domain; the registrable domain is.
 *
 * Nothing here fetches anything. It only decides what a host is allowed to become.
 */

/**
 * Hosts that belong to a site builder or a document platform, not to the employer. Matched on the
 * registrable domain, so `acme.notion.site` is rejected and `notion.site.acme.com` is not.
 */
export const PLATFORM_HOSTS: readonly string[] = [
  "notion.site",
  "notion.so",
  "webflow.io",
  "wixsite.com",
  "wix.com",
  "squarespace.com",
  "godaddysites.com",
  "github.io",
  "gitlab.io",
  "super.site",
  "carrd.co",
  "framer.website",
  "framer.app",
  "bubbleapps.io",
  "readme.io",
  "gitbook.io",
  "myshopify.com",
  "shopify.com",
  "strikingly.com",
  "weblium.site",
  "tilda.ws",
  "tumblr.com",
  "wordpress.com",
  "blogspot.com",
  "medium.com",
  "substack.com",
  "linktr.ee",
  "beacons.ai",
  "sites.google.com",
  "forms.gle",
  "docs.google.com",
  "drive.google.com",
  "canva.site",
  "canva.com",
];

/** Second-level labels that are part of the public suffix, so the registrable domain keeps three labels. */
const MULTI_LABEL_SUFFIXES = [
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.in",
  "net.in",
  "org.in",
  "com.br",
  "com.mx",
  "com.ar",
  "com.sg",
  "com.hk",
  "com.my",
  "com.ph",
  "com.tw",
  "com.tr",
  "com.cn",
  "com.pl",
  "com.ua",
  "co.jp",
  "co.kr",
  "co.za",
  "co.il",
  "co.th",
  "co.id",
  "com.sa",
  "com.eg",
  "com.ng",
  "com.pk",
  "com.bd",
  "com.vn",
];

/** Lowercase, strip scheme, credentials, port, path, and a leading www. */
export function toHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = String(raw).trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split("/")[0].split("?")[0].split("#")[0];
  value = value.split("@").pop() || "";
  value = value.split(":")[0];
  value = value.replace(/^www\./, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) return null;
  if (value.startsWith(".") || value.includes("..")) return null;
  return value;
}

/** The registrable domain of a host: acme.co.uk stays acme.co.uk, careers.acme.com becomes acme.com. */
export function registrableDomain(host: string): string | null {
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return null;
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_LABEL_SUFFIXES.includes(lastTwo)) {
    return parts.length >= 3 ? parts.slice(-3).join(".") : null;
  }
  return lastTwo;
}

/** True when the registrable domain belongs to a site builder or document platform. */
export function isPlatformHost(host: string): boolean {
  const registrable = registrableDomain(host);
  if (!registrable) return false;
  return PLATFORM_HOSTS.some((platform) => registrable === platform || registrable.endsWith(`.${platform}`));
}

export type NormalizedDomain = { domain: string; input: string; normalized: boolean } | null;

/**
 * What a candidate may be stored as, or null when it must not be stored at all.
 * Returns null for a platform host, a malformed host, or a bare public suffix.
 */
export function normalizeEmployerDomain(raw: string | null | undefined): NormalizedDomain {
  const host = toHost(raw);
  if (!host) return null;
  if (isPlatformHost(host)) return null;
  const registrable = registrableDomain(host);
  if (!registrable) return null;
  // A two-label registrable domain that is itself a public suffix (e.g. "co.uk") is not a company.
  if (MULTI_LABEL_SUFFIXES.includes(registrable)) return null;
  return { domain: registrable, input: host, normalized: registrable !== host };
}
