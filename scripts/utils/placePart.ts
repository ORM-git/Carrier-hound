/**
 * One place name from a field that is sometimes a string and sometimes an object.
 *
 * ATS payloads are not consistent: Breezy sends `location.state` as `{ id: 'ON', name: 'Ontario' }` while `city` is a
 * plain string, and the other boards do the same in their own fields. Joining those parts with a bare
 * `[city, state, country].filter(Boolean).join(', ')` stringifies the object, so the stored location reads
 * "Mumbai, [object Object], India" and the card prints exactly that (owner report 14 Dec, two Lexlegis cards on
 * /jobs?city=Mumbai).
 *
 * Breezy got its own local copy of this on 14 Dec; every adapter that builds a location out of parts uses this one, so
 * the rule is written once: a string is used as-is, an object contributes its name and then its code, and anything
 * else contributes nothing at all - never the string "[object Object]".
 */
export function placePart(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    const obj = value as { name?: unknown; id?: unknown; code?: unknown; province?: unknown };
    for (const candidate of [obj.name, obj.province, obj.id, obj.code]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
  }
  return undefined;
}
