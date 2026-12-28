// The one reader of a resume's location line, for the Resume page and for onboarding (row 212). It is a file of its own
// because onboarding/resumeProfile.ts imports resume/parser.ts, so the parser cannot import it back.
import { placeName } from "@/lib/geo/placeName";

/** A place line: one to three title-cased segments ("Bangalore", "Bangalore, India", "Bengaluru, Karnataka, India"). */
const LOCATION_SHAPE = /^[A-Z][A-Za-zÀ-ɏ .'-]{1,40}(?:,\s*[A-Z][A-Za-zÀ-ɏ .'-]{1,40}){0,2}$/;

/** The first line near the top that names a place, with its index, or null when no line does. */
export function findLocationLine(lines: string[]): { place: string; index: number } | null {
  for (let i = 0; i < Math.min(lines.length, 25); i++) {
    const line = lines[i];
    if (!LOCATION_SHAPE.test(line) || /\d/.test(line)) continue;
    // Skip an institution line in an education section, e.g. "Indian Institute of Technology, Delhi".
    if (/\b(university|institute|college|school|academy)\b/i.test(line)) continue;
    // A skills, languages or employer line passes the shape; keep scanning for a line that names a place.
    const place = placeName(line);
    if (place) return { place, index: i };
  }
  return null;
}
