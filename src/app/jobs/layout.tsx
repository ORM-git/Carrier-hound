import type { Metadata } from "next";

/**
 * The feed and a single job share one path: the detail is /jobs?id=<uuid>, a query variant of the same page.
 * Without a canonical of its own, a crawler that discovers those URLs indexes each as a separate page, and the
 * root layout's canonical ("/") would claim the whole feed belongs to the home page. The canonical is the feed,
 * which is what the sitemap lists.
 */
export const metadata: Metadata = {
  alternates: { canonical: "https://careermonke.com/jobs" },
};

export default function JobsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
