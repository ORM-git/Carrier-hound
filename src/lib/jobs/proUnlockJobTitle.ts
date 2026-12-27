import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { stripHtmlAndExecutableMarkup } from "@/lib/security/xss";

/**
 * The title a reader sees on a job the Pro-unlock path returned.
 *
 * Row 254: the Similar jobs rail on a job detail listed a card titled "SW_ENGINEER". Every feed-shaped read cleans a
 * title before it reaches a card - the recommended and search routes, top10, radar and the ticker all call
 * cleanJobTitle - but the Pro-unlock read, which is the path a job opened by direct link comes back through and the pool
 * the rail is built from, stripped markup and stopped there. One posting therefore had two titles depending on how the
 * reader reached it.
 *
 * Kept in its own module rather than inline in service.ts so the transform can be pinned by a unit test: service.ts
 * pulls the whole app graph in (next/link, components), which a test of one string transform should not have to load.
 */
export function proUnlockJobTitle(raw: string | null | undefined): string {
  return cleanJobTitle(stripHtmlAndExecutableMarkup(raw || "Untitled Position"));
}
