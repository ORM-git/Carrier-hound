import type { Metadata } from "next";
import WorldwideClient from "@/components/worldwide/WorldwideClient";
import { getWorldwideCompanies } from "@/lib/api/worldwide";

export const metadata: Metadata = {
  title: "Worldwide Companies | Career Monke",
  description: "Browse employers hiring remote roles worldwide.",
  alternates: {
    canonical: "/worldwide",
  },
  openGraph: {
    title: "Worldwide Companies | Career Monke",
    description: "Browse employers hiring remote roles worldwide.",
    url: "https://careermonke.com/worldwide",
  },
};

export default async function WorldwidePage() {
  const companies = await getWorldwideCompanies();
  return <WorldwideClient initialCompanies={companies} />;
}
