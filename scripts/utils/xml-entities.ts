/**
 * Decode HTML/XML character entities in short text fields (titles, locations, departments, URLs).
 * Some feeds double or triple encode ("&amp;amp;"), so decode until the text is stable (max 5 passes).
 * Do not use on description HTML: decoding "&lt;p&gt;" there would create markup.
 */
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeOnce(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

export function decodeEntitiesDeep(input: string): string {
  let cur = input;
  for (let i = 0; i < 5; i++) {
    const next = decodeOnce(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}
