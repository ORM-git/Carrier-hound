/**
 * One implementation of "what does this posting state about work authorization", called where the raw
 * description still exists rather than on the truncated copy we store.
 *
 * The stored description is capped (4,000 characters for most adapters, 1,500 for a few), and requirement
 * lines usually sit at the bottom of a long posting, so classifying the stored copy silently misses them.
 * These helpers read the full text and return the same WorkAuthRequirements object the display path uses.
 */
import { stripDescriptionText, cleanAndTruncateDescription } from './sanitizer';
import {
  extractWorkAuthorizationRequirements,
  type WorkAuthRequirements,
} from '../../src/lib/jobs/workAuthorizationRequirements';

/** Classification from the full description text, or null when there is no text to read. */
export function classifyDescription(raw: string | null | undefined): WorkAuthRequirements | null {
  const text = stripDescriptionText(raw);
  if (!text) return null;
  return extractWorkAuthorizationRequirements({ description: text });
}

/**
 * Both halves from one read of the raw text: the description as we store it (truncated exactly as before)
 * and the classification from the untruncated text. Call this where an adapter already truncates.
 */
export function classifyAndTruncateDescription(
  raw: string | null | undefined,
  maxChars = 4000
): { description: string | null; requirements: WorkAuthRequirements | null } {
  const text = stripDescriptionText(raw);
  if (!text) return { description: null, requirements: null };
  const description =
    text.length > maxChars ? text.substring(0, Math.max(0, maxChars - 3)).trim() + '...' : text;
  return { description, requirements: extractWorkAuthorizationRequirements({ description: text }) };
}
