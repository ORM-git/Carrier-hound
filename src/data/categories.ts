// TODO: REPLACE WITH REAL CONTENT
// The `count` field is gone: it carried invented numbers ("12,450 jobs") that were rendered to readers as fact, and
// four entries sat at 0 while the database held jobs for them. A count belongs here only when it comes from the same
// query that builds the list.
export interface CategoryItem {
  id: string;
  name: string;
  slug: string;
}

export const CATEGORIES: CategoryItem[] = [
  { id: "software", name: "Software Development", slug: "software" },
  { id: "engineering", name: "Engineering", slug: "engineering" },
  { id: "technology", name: "Technology & IT", slug: "technology" },
  { id: "data-analytics", name: "Data & Analytics", slug: "data-analytics" },
  { id: "devops-cloud", name: "DevOps & Cloud", slug: "devops" },
  { id: "ai-ml", name: "AI & Machine Learning", slug: "ai-ml" },
  { id: "product", name: "Product Management", slug: "product" },
  { id: "design", name: "Product & UI/UX Design", slug: "design" },
  { id: "art-design", name: "Art & Graphic Design", slug: "art-design" },
  { id: "marketing", name: "Marketing & Growth", slug: "marketing" },
  { id: "sales", name: "Sales & Account Exec", slug: "sales" },
  { id: "customer-support", name: "Customer Support", slug: "customer-support" },
  { id: "customer-success", name: "Customer Success", slug: "customer-success" },
  { id: "finance", name: "Finance & Accounting", slug: "finance" },
  { id: "hr-talent", name: "HR & People Ops", slug: "hr" },
  { id: "recruiting", name: "Recruiting & Talent Acquisition", slug: "recruiting" },
  { id: "operations", name: "Business Operations", slug: "operations" },
  { id: "legal", name: "Legal & Compliance", slug: "legal" },
  { id: "writing-content", name: "Writing & Content Creation", slug: "writing" },
  { id: "cyber-security", name: "Cyber Security & InfoSec", slug: "cyber-security" },
  { id: "mobile-dev", name: "Mobile Development (iOS/Android)", slug: "mobile-dev" },
  { id: "qa-testing", name: "Quality Assurance & QA", slug: "qa-testing" },
  { id: "project-mgmt", name: "Project & Program Management", slug: "project-mgmt" },
  { id: "business-dev", name: "Business Development & Partnerships", slug: "business-dev" },
  { id: "healthcare", name: "Healthcare & Biotech", slug: "healthcare" },
  { id: "education", name: "Education & Teaching", slug: "education" },
  { id: "consulting", name: "Strategy & Consulting", slug: "consulting" },
  { id: "supply-chain", name: "Supply Chain & Logistics", slug: "supply-chain" },
  { id: "translation", name: "Translation & Localization", slug: "translation" },
  { id: "product-marketing", name: "Product Marketing (PMM)", slug: "product-marketing" },
  { id: "executive", name: "Executive & Leadership", slug: "executive" },
  { id: "architecture", name: "Systems Architecture", slug: "architecture" },
  { id: "data-science", name: "Data Science & Statistics", slug: "data-science" },
  { id: "hardware", name: "Hardware & Firmware", slug: "hardware" },
  { id: "logistics", name: "Logistics & Supply Chain", slug: "logistics" },
  { id: "construction-trades", name: "Construction & Skilled Trades", slug: "construction-trades" },
  { id: "hospitality", name: "Hospitality & Food Service", slug: "hospitality" },
  { id: "retail", name: "Retail", slug: "retail" },
  { id: "something-else", name: "Something else...", slug: "other" },
];
