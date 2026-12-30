import type { Metadata } from "next";
import "@/styles/jakarta-local.css";
import "@/styles/pricing-mobile-font.css";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Pricing | Career Monke",
  description: "Career Monke pricing: Weekly, Monthly and Quarterly plans for full access to unindexed remote job listings.",
  alternates: {
    canonical: "/pricing",
  },
  openGraph: {
    title: "Pricing | Career Monke",
    description: "Career Monke pricing: Weekly, Monthly and Quarterly plans for full access to unindexed remote job listings.",
    url: "https://careermonke.com/pricing",
  },
};

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
