/**
 * Job titles as a reader should see them.
 *
 * Live, 22 Dec: the feed and the job detail page printed the scraper's own requisition strings - "ECT2_Embedded-
 * IoT-TestEngineer_Kadi", "IN_RBIC_BPS Co-ordinator and Industrial Engineer_VDS_IN", "BGSW_SAP_Sr.FICO_Consultant".
 * A reader sees an internal filename where the role belongs. The fix is here, not in the layout: strip the
 * requisition codes from the ends, split the separators the scraper used, and leave every real word alone.
 *
 * The rules are deliberately conservative, because a wrong title is worse than an ugly one:
 *  - Only tokens at the ENDS are dropped. A code inside a title ("BPS Co-ordinator and Industrial Engineer") is left
 *    where it is; guessing that an interior word is noise is how a role loses its meaning.
 *  - A dropped token must look like a code: all upper case (or digits), two characters or more, and not a real acronym
 *    a role uses ("SAP", "SQL", "AWS"). "BGSW", "RBIC", "VDS", "EAL1", "ECT2" go; "SAP" stays.
 *  - Capitals mark a code only when they stand out: another part of the title must read as a word or a phrase. In
 *    "SENIOR_DATA_ENGINEER" none does, so nothing tells a word from a code and only a part with a digit is dropped.
 *  - Underscores become spaces. A hyphen inside a word stays, because "Co-ordinator" is spelled that way.
 *  - A camel-case run is split where a lower-case letter is followed by a capital and then a lower-case letter, so
 *    "TestEngineer" becomes "Test Engineer" and "DevOps" is untouched. A name in COMPOUND_WORDS is not split.
 */

/** Upper-case tokens that are words a job title really uses, so they are never stripped as codes. */
const TITLE_ACRONYMS = new Set([
  "AI", "API", "AWS", "BI", "CAD", "CI", "CRM", "CSS", "CV", "DBA", "ERP", "ETL", "GIS", "GO", "HR", "HTML", "IT",
  "JS", "ML", "PHP", "PM", "QA", "R", "SAP", "SEO", "SQL", "UI", "UX", "VP",
]);

/** A token the scraper used as a requisition or site code rather than as part of the role. */
function isRequisitionToken(token: string): boolean {
  if (!token) return false;
  if (TITLE_ACRONYMS.has(token)) return false;
  // Must be upper case or digits only - a mixed-case word is part of the title.
  if (!/^[A-Z0-9.&/+-]+$/.test(token)) return false;
  // A single letter is not a code ("C Developer", "R Programmer").
  if (token.replace(/[^A-Z0-9]/g, "").length < 2) return false;
  // Everything else all-caps is a code. A real acronym a role uses is in the list above; the scraper's site and
  // requisition tokens (BGSW, RBIC, VDS, IN, EAL1, ECT2) are not.
  return true;
}

/** "Consultant", "采购工程师" or "DATA ENGINEER": a part that capitals stand out from. "of" and "(m/w/d)" are not. */
const READS_AS_WORDS = /\p{Ll}{3}|\p{Lo}{2}|\s/u;

/**
 * Names spelled with a capital inside, which the split below must leave whole: "JavaScript" read "Java Script" to a reader.
 * This list is a STOPGAP, not the design. The rule for telling a compound word from two words is undecided (row 516), so
 * a name that is not here can still be split. Some entries survive the split without the list; they are here as cover.
 */
export const COMPOUND_WORDS = [
  "JavaScript", "TypeScript", "WordPress", "PowerPoint", "YouTube", "SharePoint", "NodeJS", "Postgres", "MySQL",
  "MongoDB", "GitLab", "OpenAI", "PyTorch", "TensorFlow", "FastAPI", "NextJS", "VueJS", "AngularJS",
  "PowerShell", "HubSpot", "BigQuery", "QuickBooks", "SolidWorks", "PeopleSoft", "NetSuite", "OpenShift", "CloudFormation",
];
const COMPOUNDS = new RegExp(COMPOUND_WORDS.join("|"), "gi");

/** Whether a split at this boundary would cut a listed name that stands as its own word in the run. */
function cutsCompound(run: string, boundary: number): boolean {
  return Array.from(run.matchAll(COMPOUNDS)).some((match) => {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    // Any letter case matches, so "HappyTorch" holds "pyTorch" and "OpenAirport" holds "OpenAi". Those still split.
    const startsWord = start === 0 || /[^A-Za-z]/.test(run[start - 1]) || /[A-Z]/.test(run[start]);
    const endsWord = !/[a-z]/.test(run[end] ?? "");
    return startsWord && endsWord && start < boundary && boundary < end;
  });
}

/** Split a camel-case run without touching acronyms or existing words. */
function splitCamel(run: string): string {
  // Both halves have to be words, not a prefix. The trailing run must be a word of at least four letters
  // ("TestEngineer" splits, "DevOps" does not, "Ops" being two), and the leading run must be at least three
  // ("eCommerce", "eDiscovery", "DrHouse" and "InDesign" are one word each: a one- or two-letter leading run is a
  // prefix or an abbreviation, never a word that ends and starts again). Measured on the live title corpus, 28 Dec:
  // those four were the only top-twenty camel words the rule cut that should have stayed whole.
  return run
    .replace(/([a-z]{3,})([A-Z])(?=[a-z]{3,})/g, (pair, before, after, at) =>
      // The boundary is the capital's own offset, which is the start of the match plus the leading run - not the start
      // plus one, which is where a single-character pattern put it and where a longer one would ask cutsCompound about
      // the wrong letter.
      cutsCompound(run, at + before.length) ? pair : `${before} ${after}`)
    // A hyphen followed by a capital is the scraper's separator ("Embedded-IoT-Test"); "Co-ordinator" keeps its hyphen.
    .replace(/-([A-Z])/g, " $1");
}

export function cleanJobTitle(raw: string): string {
  const source = String(raw ?? "").trim();
  if (!source) return source;
  // The scraper's separator is the underscore; it does not appear in a real role name.
  if (!source.includes("_")) return splitCamel(source).replace(/\s+/g, " ").trim();

  const parts = source.split("_").map((p) => p.trim()).filter(Boolean);
  const capitalsStandOut = parts.some((part) => READS_AS_WORDS.test(part));
  const isCode = (part: string) => isRequisitionToken(part) && (capitalsStandOut || /\d/.test(part));
  // Strip codes from the ends only.
  while (parts.length > 1 && isCode(parts[0])) parts.shift();
  while (parts.length > 1 && isCode(parts[parts.length - 1])) parts.pop();

  const joined = parts.join(" ");
  return splitCamel(joined).replace(/\s+/g, " ").trim();
}
