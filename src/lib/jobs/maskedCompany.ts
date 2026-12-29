/**
 * The label the server sends in place of a company name it is withholding.
 *
 * /api/radar/jobs masks the company for a reader who is not a paying subscriber by sending this
 * string (route.ts: `company: isPaid ? row.company || "" : "Verified Employer"`). It is a placeholder,
 * not an attribute: no employer was checked. A surface that prints it as the company name tells a
 * reader the employer is verified, which is a claim nobody made. Job cards and the detail page
 * already print "Company hidden" for the same row; the radar's lists did not.
 */
export const SERVER_MASKED_COMPANY = "Verified Employer";

/** What a reader sees where the server withheld the name. */
export const MASKED_COMPANY_LABEL = "Company hidden";

/** The company name a reader may be shown: the real name, or the hidden label. Never the server's placeholder. */
export function companyNameForReader(raw: string | null | undefined): string {
  const name = (raw ?? "").trim();
  if (!name || name === SERVER_MASKED_COMPANY) return MASKED_COMPANY_LABEL;
  return name;
}
