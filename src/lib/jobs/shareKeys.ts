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
