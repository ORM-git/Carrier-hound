// One rule for "is this string a place?", shared by every door that stores or shows a person's location.
//
// Row 34, 11 Dec: a title-cased comma pair is not evidence of a place - the shape test alone stored "SQL, MS Excel",
// "English, Hindi" and "Proveer Consulting, Virtual" as people's locations. Row 34 again, 20 Dec: the Resume page
// parses with a second parser (`src/lib/resume/parser.ts`) that never had this check, so a resume with no place in it
// was read as "Python, SQL" from its skills line. A wrong location moves jobs in and out of a person's feed without
// anyone seeing it; null costs them the location fit, which is the cheaper error.
//
// The rule: the first segment has to be a city the geo registry knows, or the whole value has to be a single country.
import { resolveLocation } from "@/lib/geo/cities";
import { stripControlChars, stripHtmlAndExecutableMarkup } from "@/lib/security/xss";

export const PLACE_NAME_MAX_CHARS = 120;

export function placeName(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = stripControlChars(stripHtmlAndExecutableMarkup(String(value)))
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PLACE_NAME_MAX_CHARS)
    .trim();
  if (!cleaned) return null;
  const segments = cleaned.split(",").map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return null;
  if (resolveLocation(segments[0], null, null, null).type === "city") return cleaned;
  if (segments.length === 1 && resolveLocation(segments[0], null, null, null).type === "country") return cleaned;
  return null;
}
