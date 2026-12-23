/**
 * Link builders shared by the detail view and the feed card menu.
 *
 * These used to live inside JobDetailView.tsx, which meant JobCardMenu's static
 * import of them pulled the whole 83KB detail module into the feed's route
 * chunk, defeating the dynamic import of the detail view. They are pure string
 * builders with no component code, so they live here now.
 */
import { getSiteUrl } from "@/lib/siteUrl";

export const VERIFIED_SUPPORT_EMAIL = "support@careermonke.com";

export function getCanonicalJobUrl(jobId: string): string {
  const base =
    typeof window !== "undefined" && window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : getSiteUrl();
  return `${base}/jobs?id=${encodeURIComponent(jobId)}`;
}

/** `locked`: the employer is hidden from this viewer, so it never goes into the link (support resolves it from the Job ID). */
export function getReportJobMailto(job: { id: string; title: string; company?: string }, locked = false): string {
  const canonicalUrl = getCanonicalJobUrl(job.id);
  const subject = encodeURIComponent(`[Job Issue] ${job.title} (${job.id})`);
  const company = locked ? "Locked" : job.company || "N/A";
  const body = encodeURIComponent(
    `Job ID: ${job.id}\nJob Title: ${job.title}\nCompany: ${company}\nURL: ${canonicalUrl}\n\nPlease describe the issue with this job posting:`
  );
  return `mailto:${VERIFIED_SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}
