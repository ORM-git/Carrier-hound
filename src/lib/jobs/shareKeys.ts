/**
 * The keys a score breakdown's shares can carry, and the word each is drawn under (26 Dec 2026).
 *
 * Their own module because they are read by client components and by the scorer: displayScore pulls the ranking and
 * resume modules with it, so a card importing the key list from there drags the server graph into the client bundle -
 * which the admin-allow-list boundary cell catches, correctly.
 */
export const SHARE_KEYS = ["skills", "experience", "seniority", "industry", "role"] as const;

export const SHARE_LABELS: Record<(typeof SHARE_KEYS)[number], string> = {
  skills: "Skills",
  experience: "Experience",
  seniority: "Seniority",
  industry: "Industry",
  role: "Role",
};

/**
 * The four factors a match score is made of, in the order the card, the detail and the bars draw them (27 Dec 2026).
 *
 * `role` is a fifth SHARE a row can carry - the credit a title earns - but it is not one of the four factors the score
 * is composed of, so the qualifier never counts it.
 */
export const FACTOR_KEYS = ["skills", "experience", "seniority", "industry"] as const;

/**
 * How many of the four factors the row actually stated, 0-4.
 *
 * The input is a breakdown's `credited` map: a key present there is a part the posting (or the resume) did not state and
 * the scorer credited, so the part is not one of the factors the number rests on. One function, read by the card, the
 * detail and the API response, so the three cannot drift - the rule this module exists for.
 */
export function statedFactorCount(credited?: Partial<Record<(typeof FACTOR_KEYS)[number], unknown>> | null): number {
  if (!credited) return FACTOR_KEYS.length;
  return FACTOR_KEYS.reduce((n, key) => n + (credited[key] ? 0 : 1), 0);
}

/** "2 of 4 factors": the count alone, for a surface whose number is already drawn (the card's ring). */
export function statedFactorsPhrase(count: number): string {
  return `${count} of ${FACTOR_KEYS.length} factors`;
}

/** "68 · 2 of 4 factors": the number and the count in one line, for a surface that prints the number as text. */
export function statedFactorsLine(score: number, count: number): string {
  return `${score} · ${statedFactorsPhrase(count)}`;
}
