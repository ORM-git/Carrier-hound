/** Relative "posted" label for job cards ("Just now", "5h ago", "Yesterday", "3d ago", else "Dec 3"). Shared by the jobs API routes and the jobs service. */
export function formatPostedDate(dateStr?: string | null): string {
  if (!dateStr) return "Recently";
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffHours = Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60));
    if (diffHours < 1) return "Just now";
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 30) return `${diffDays}d ago`;
    // A date from an earlier year carries its year. "Jun 28" for a 2018 posting reads as this past June, which is a
    // false statement about the posting rather than a missing one, and the year is the fact a reader needs there.
    // Inside the current year the label keeps the bare day and month it has always had.
    // An unparseable date keeps its current wording: the timezone suite pins "Invalid Date" as a known gap for the
    // owner to decide, so this branch does not quietly change it.
    if (Number.isNaN(d.getTime())) return d.toLocaleDateString();
    if (d.getFullYear() === now.getFullYear()) {
      return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
    return `${d.toLocaleDateString(undefined, { month: "short" })} ${d.getFullYear()}`;
  } catch {
    return "Recently";
  }
}
