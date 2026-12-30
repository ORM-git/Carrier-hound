import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";
import {
  categoryFilterSpec,
  matchesCategorySpec,
} from "../categoryTitleFallback";

/**
 * A corpus fixture for the classifier: real titles that were actually wrong on the live board, one expected
 * category each, covering the five families that decide most rows and the guards between them.
 *
 * Why a population fixture and not more case tests: every other assertion in this folder says "this title gets
 * this category". None of them says "this class of title never does", which is why 132 green tests sat beside a
 * column 38.9% wrong in devops and 64.8% wrong in product. This file is meant to fail when a rule ORDER changes,
 * when a term is dropped that was carrying work (the `ops` removal on 13 Dec should have failed something), and
 * when a guard stops guarding.
 *
 * Two things to know before editing it:
 *
 *  - The expectations are today's behaviour, not the intended behaviour, so the file is green on the commit that
 *    adds it. Where the classifier is wrong, the case is still pinned - a fixture that is red from birth gets
 *    ignored - and the known-wrong rows are named at the bottom rather than silently corrected.
 *  - `scripts/` is reachable from vitest only because this file lives under `src/**` and imports across the
 *    boundary. A test file placed under `scripts/` would be silently skipped by the include pattern; put it here.
 *  - These cases were written from the corpus rather than from the incident that prompted the file, so they cover
 *    what that corpus happened to contain. A corpus built this way is never complete: add a row from each real
 *    failure instead of assuming the file already has it.
 *  - The chip block asserts the EFFECTIVE spec for a chip, not which key a term lives in. A term fed by two keys into
 *    one chip can be dropped from one of them without failing, and that is correct: the chip still matches it. Do not
 *    "close" that by asserting the per-key list - it would fail on a harmless move of a term between two keys that
 *    feed the same chip, and catch nothing the effective assertion misses.
 */
describe("classifier corpus fixture", () => {
  it.each([
  // product
  ['Staff Product Manager, Data Platform', 'product'], // devops until 14 Dec: 'platform' alone was the match
  ['Technical Product Manager', 'product'],
  ['Product Manager', 'product'],
  ['Principal Product Manager, Technical, Amazon Key', 'product'],
  ['Growth Product Manager - Customer Acquisition (German Speaking)', 'product'],
  ['Sr. Product Manager - Tech, RL Supply Chain, Amazon Leo', 'product'],
  ['Product Manager (Trading Core & Infrastructure)', 'product'], // devops until 14 Dec: 'infrastructure' alone
['Product Lead - AI Stockbroking', 'product'], // ai until 30 Dec: the title names a product role and AI is the domain it works in
  // program-management
  ['Stage - Project Manager & Automation (F/H) - Paris', 'program-management'],
  ['Senior Program Manager', 'program-management'],
  ['Restoration Assistant Project Manager', 'program-management'],
  ['Technical Project Manager', 'program-management'],
  ['Project Manager', 'program-management'],
  ['Product Data Project Manager', 'program-management'],
  ['Project Manager II, Transit Construction', 'construction-trades'],
  ['Construction Project Manager - Foundations - Michels Power, Inc.', 'construction-trades'],
  // devops
  ['Lead Platform Engineer (DevOps- Contract)', 'devops'],
  ['Platform Engineer (Hybrid) Clearance Required', 'devops'],
  ['Senior DevOps/Infrastructure Engineer', 'devops'],
  ['Senior Platform Engineer', 'devops'],
  ['Platform Engineer', 'devops'],
  ['Devops Engineer', 'devops'],
  ['Senior Site Reliability Engineer', 'devops'],
  ['Senior Data Platform Engineer (Microsoft Fabric)', 'devops'],
  // design
  ['Designer Produit Senior', 'design'],
  ['Senior Graphic Designer', 'design'],
  ['Senior Product Designer', 'design'],
['Staff Product Designer, AI (East Coast)', 'design'], // ai until 30 Dec: a designer at an AI company is still a designer
  ['Bridge CAD Designer / Technician', 'design'], // #2108 moves this to 'engineering'
  ['Senior Brand / Visual Designer (m/f/d)', 'design'],
  ['Senior Brand Designer', 'design'],
  ['Senior Manager, Product Design - Security', 'devops'], // #2108 moves this to 'design'
  // construction-trades
  ['Construction Project Safety Advisor - Data Center', 'construction-trades'],
  ['Carpenter - Commercial Millwork', 'construction-trades'],
  ['Foreman, Highway Maintenance Operations', 'construction-trades'],
  ['Electrician', 'construction-trades'],
  ['Tower Crew Foreman', 'construction-trades'],
  ['Lead Carpenter / Drywaller / Painter - Skilled Tradesmen - KS', 'construction-trades'],
  ['Accounting Manager at Ascape Landscape and Construction', 'finance'],
  ['Project Manager II, Transit Construction', 'construction-trades'],
  // one case per rule term that decides a family, so dropping a term fails something
  ['Senior Business Analyst/Scrum Master', 'program-management'],  // scrum
  ['Sr. Specialist/TPM – L1 Test Management', 'program-management'],  // tpm
  ['PMO for Private Banking & Wealth Management', 'program-management'],  // pmo
  ['Delivery Manager, L2C, US', 'program-management'],  // delivery manager
  ['Project Planner', 'program-management'],  // project planner
  ['Program Director', 'program-management'],  // program director
  ['SRE Partner [Vaga Afirmativa para PCD]', 'devops'],  // sre
  ['Senior Site Reliability Engineer', 'devops'],  // site reliability
  ['Lead Cloud Engineer', 'devops'],  // cloud engineer
  ['Lead Platform Engineer (DevOps- Contract)', 'devops'],  // platform engineer
  ['Consumer Panel UX Researcher', 'design'],  // ux
  ['Senior Graphic Designer', 'design'],  // graphic design
  ['Senior Designer, Visual Interaction Design', 'design'],  // interaction design
  ['Electrician', 'construction-trades'],  // electrician
  ['Plumber', 'construction-trades'],  // plumber
  ['Structural Welder', 'construction-trades'],  // welder
  ['Foreman, Highway Maintenance Operations', 'construction-trades'],  // foreman
  ['Product Owner', 'product'],  // product owner
  ['Head of Product Operations', 'product'],  // head of product
['Product Lead - AI Stockbroking', 'product'],  // product lead; ai until 30 Dec
  // 13 Dec: the pair that the delivery list can bite on - bare tpm is delivery, technical product manager is product.
  ['TPM III', 'program-management'],
  ['Technical Product Manager', 'product'],
  ['Senior Technical Product Manager', 'product'],
  // the five dual titles, which land delivery because the program branch runs before the product rule
  ['Senior Technical Project Manager and Product Owner - Marketing', 'program-management'],
  ['Product Manager - PMO / Transformation', 'program-management'],
  ['Professional Delivery Manager / Product Owner (m/w/d) (Ref.Nr.: 48529)', 'program-management'],
  ['Project Manager / Product Owner - Data & Manufacturing', 'program-management'],
  ['Technical Program / Product Manager (TPM)', 'program-management'],
  // guards
  ['Senior Product Designer', 'design'],
  ['Construction Project Manager - Foundations - Michels Power, Inc.', 'construction-trades'],
['Staff Product Designer, AI (East Coast)', 'design'], // ai until 30 Dec
  ['Sr Staff Product Designer - Krak', 'design'],
  ['Associate Product Designer', 'design'],
  ['Construction Project Manager at Raineri Construction', 'construction-trades'],
  ['Construction Project Manager - New York City', 'construction-trades'],
  ['Senior Construction Project Manager', 'construction-trades'],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  /**
   * Known wrong today, pinned so the fix is visible and the regression is caught from both sides. These are the
   * rows the live board got wrong; the expectation is what the classifier should say, and it is asserted nowhere
   * until the rule lands, so they live here as data:
   *
   *   "Senior Manager, Product Design - Security"   -> devops today, design after #2108
   *   "Bridge CAD Designer / Technician"            -> design today, engineering after #2108
   *   "Registered Nurse" stored as engineering      -> the `other` hole; healthcare is the intended answer
   *   "Legal Solutions Engineer"                    -> legal after the head-role fix (engineer-head-role.patch)
   */
});

/**
 * The chip term map, not the classifier. `CATEGORY_TITLE_FALLBACK_TERMS` decides which rows a category chip selects,
 * so a dropped term silently changes what a reader sees under a chip while every category value stays the same. One
 * case per (slug, term) pair that decides a chip, each carrying a real title from the same corpus.
 *
 * Provenance, and it is the honest limit of this whole file: these cases were lifted from the corpus as it stood on
 * 13 Dec, so they cover the terms that corpus happened to contain - not the terms that matter. Every pair below had
 * at least one real title behind it when the block was written (729 pairs, no pair invented to fill a gap). When a
 * real failure lands on a term that is not here, add the row; do not trust the file to be complete because it is
 * long. The 13 Dec `ops` gap is the example: the fixture would have caught it only if someone had written that row
 * first.
 *
 * These assert the effective spec for the chip, not which key a term lives in: a term fed by two keys into one chip
 * can be dropped from one of them without failing, and that is correct, because the chip still matches it. A per-key
 * assertion would fail on a harmless refactor and catch nothing extra.
 */
describe("chip term map", () => {
  const CASES: Array<[string, string, string]> = [
  ['education', 'education', 'Education Specialist Tutor (Reading, Writing & Math)'],
  ['education', 'teacher', 'Infant Assistant Teacher'],
  ['education', 'teaching', 'Data Analysis Teaching Experts'],
  ['logistics', 'logistics', 'Logistics Support'],
  ['logistics', 'warehouse', 'Warehouse Coordinator'],
  ['logistics', 'supply chain', 'Sr. Product Manager - Tech, RL Supply Chain, Amazon Leo'],
  ['logistics', 'procurement', 'Oracle Cloud Procurement, Leader'],
  ['logistics', 'sourcing', 'Director-Strategic Sourcing'],
  ['logistics', 'inventory', 'Inventory Control Associate'],
  ['logistics', 'fulfilment', 'Manager-  Fulfilment & Experience'],
  ['logistics', 'fulfillment', 'Fulfillment Buyer (Datacenter)'],
  ['logistics', 'distribution center', 'Distribution Center Associate'],
  ['logistics', 'transportation', 'Registered Nurse (RN) - Ground Transportation - Night'],
  ['logistics', 'freight', 'Freight Dispatchers Wanted (Experienced & Entry-Level) – Work From Home & Earn $8,000 to $15,000+ Per Month'],
  ['logistics', 'fleet', 'Mobile Fleet Mechanic'],
  ['logistics', 'dispatch', 'Crisis Dispatch Representative'],
  ['logistics', 'driver', 'Valet Driver'],
  ['logistics', 'cdl', 'Regional CDL A Run--Typically Home Daily'],
  ['construction-trades', 'construction', 'Construction Project Safety Advisor - Data Center'],
  ['construction-trades', 'electrician', 'Electrician'],
  ['construction-trades', 'plumber', 'Plumber'],
  ['hospitality', 'hospitality', 'REVELxp - Hospitality Manager, Mississippi State University'],
  ['hospitality', 'hotel', 'Panettiere, Season 2027 - Splendido Mare, a Belmond Hotel Portofino'],
  ['hospitality', 'restaurant', 'Restaurant Host/Cashier'],
  ['retail', 'retail', 'Retail Sales Associate'],
  ['retail', 'cashier', 'Restaurant Host/Cashier'],
  ['retail', 'store manager', 'Assistant Store Manager | Westfield UTC'],
  ['marketing', 'marketing', 'Marketing Executive Digital & Growth - Remote Manila'],
  ['marketing', 'seo', 'Jr. SEO/AEO Growth Lead'],
  ['marketing', 'demand generation', 'Senior Demand Generation Marketing Manager – Integrated Campaigns'],
  ['marketing', 'social media', 'Social Media Manager, Dicey'],
  ['marketing', 'brand manager', 'Brand Manager Marketing TR'],
  ['marketing', 'content marketing', 'Content Marketing Manager'],
  ['marketing', 'growth marketing', 'Growth Marketing Manager (F/H)'],
  ['marketing', 'email marketing', 'Email Marketing Specialist'],
  ['marketing', 'product marketing', 'Senior Product Marketing Manager'],
  ['marketing', 'go to market', 'People Partner, Go To Market'],
  ['marketing', 'gtm', 'Technical Product Manager, GTM'],
  ['marketing', 'growth manager', 'GTM & Pipeline Growth Manager'],
  ['marketing', 'growth engineer', 'Growth Engineer - Globalization'],
  ['marketing', 'performance marketing', 'Performance Marketing Specialist'],
  ['marketing', 'search engine optimization', 'Search Engine Optimization Account Manager'],
  ['marketing', 'content strategist', 'Content Strategist (Remote US)'],
  ['marketing', 'copywriter', 'Senior Copywriter – Culture & Brand'],
  ['sales', 'sales', 'Sales Specialist'],
  ['sales', 'account executive', 'Account Executive, Enterprise'],
  ['sales', 'business development', 'Business Development Representative, Inbound'],
  ['sales', 'sales representative', 'Sales Representative'],
  ['sales', 'sales manager', 'Technical Sales Manager, Hong Kong'],
  ['sales', 'inside sales', 'Inside Sales- Beaufort, SC'],
  ['sales', 'account manager', 'Account Manager, Singapore'],
  ['sales', 'bdr', 'Founding Enterprise BDR | Spain'],
  ['sales', 'sdr', 'Senior Enterprise SDR - DACH'],
  ['finance', 'finance', 'Consultant Senior SAP Finance F/H'],
  ['finance', 'financial', 'Senior Financial Associate: Department of Nuclear Engineering - UTK'],
  ['finance', 'accountant', 'Sr accountant TA team'],
  ['finance', 'accounting', 'Accounting Clerk- McCarthy Chevrolet Olathe'],
  ['finance', 'controller', 'Finance Controller - RFA UK'],
  ['finance', 'treasury', 'Treasury Manager'],
  ['finance', 'fp&a', 'Senior Manager, FP&A'],
  ['finance', 'financial analyst', 'Financial Analyst'],
  ['finance', 'bookkeeper', 'Bookkeeper'],
  ['product', 'product manager', 'Staff Product Manager, Data Platform'],
  ['product', 'product owner', 'Product Owner'],
  ['product', 'product management', 'Director of Product Management, Growth'],
  ['product', 'product lead', 'Product Lead - AI Stockbroking'],
  ['product', 'product analyst', 'Senior Product Analyst'],
  ['product', 'product designer', 'Senior Product Designer'],
  ['product', 'head of product', 'Head of Product Operations'],
  ['product', 'product operations', 'Head of Product Operations'],
  ['product', 'product marketing', 'Senior Product Marketing Manager'],
  ['product', 'director of product', 'Director of Product, Payments'],
  ['product', 'vp product', 'VP Product'],
  ['design', 'designer', 'Designer Produit Senior'],
  ['program-management', 'program manager', 'Senior Program Manager'],
  ['program-management', 'programme manager', 'Associate Programme Manager - Air Defence'],
  ['program-management', 'program management', 'Senior, Program Management Specialist(Last Mile & Logistics Operations)[L5]'],
  ['program-management', 'programme management', 'Graduate Assistant PMO Analyst (Programme Management) - Infrastructure & Major Projects Team'],
  ['program-management', 'technical program manager', 'Technical Program Manager 3'],
  ['program-management', 'technical programme manager', 'Reference Design Technical Programme Manager'],
  ['program-management', 'technical program', 'Technical Program Manager 3'],
  ['program-management', 'tpm', 'Sr. Specialist/TPM – L1 Test Management'],
  ['program-management', 'scrum master', 'Senior Business Analyst/Scrum Master'],
  ['program-management', 'scrum', 'Senior Business Analyst/Scrum Master'],
  ['program-management', 'delivery manager', 'Delivery Manager, L2C, US'],
  ['program-management', 'delivery lead', 'Service Delivery Lead - Our Future Health - Swansea Bay & West Glamorgan'],
  ['program-management', 'delivery management', 'Senior Delivery Management Analyst (HSP Product Delivery Manager)'],
  ['program-management', 'pmo', 'PMO for Private Banking & Wealth Management'],
  ['program-management', 'project coordinator', 'Project Coordinator-Microsoft Solutions'],
  ['program-management', 'project planner', 'Project Planner'],
  ['program-management', 'program coordinator', 'Underground Explorers Program Coordinator'],
  ['program-management', 'programme coordinator', '(1983) Programme Coordinator'],
  ['program-management', 'project lead', 'Project Lead'],
  ['program-management', 'program lead', 'Signature Concierge Program Lead - US'],
  ['program-management', 'project administrator', 'Lead Project Administrator'],
  ['program-management', 'program administrator', 'Program Administrator'],
  ['program-management', 'project specialist', 'Creative Project Specialist'],
  ['program-management', 'release train engineer', 'Release Train Engineer'],
  ['program-management', 'projektleiter', 'Projektleiter Elektro'],
  ['program-management', 'projektmanager', 'Technischer Projektmanager (w/m/d)'],
  ['program-management', 'projektmanagement', 'Teamleitung Projektmanagement Hochbau (all genders)'],
  ['design', 'design', 'Rotor Control Systems Design Engineer (EU2026)'],
  ['design', 'ux', 'Consumer Panel UX Researcher'],
  ['design', 'ui', 'UI Programmer'],
  ['design', 'graphic design', 'Graphic Design Lead'],
  ['design', 'product design', 'Senior Manager, Product Design - Security'],
  ['design', 'visual design', 'Senior Manager, Visual Design'],
  ['design', 'interaction design', 'Senior Designer, Visual Interaction Design'],
  ['design', 'design lead', 'Graphic Design Lead'],
  ['design', 'design system', 'Design System Designer - Mercari'],
  ['hr', 'human resources', 'Assistant Human Resources Manager - Splendido, A Belmond Hotel Portofino'],
  ['hr', 'human resource', 'RELOCATION: Senior Bilingual Human Resource Business Partner'],
  ['hr', 'recruiter', 'Recruiter, Data Center Infrastructure'],
  ['hr', 'recruiting', 'Recruiting Specialist & HR Administrator'],
  ['hr', 'recruitment', 'Investor Recruitment Associate | Polish speaking'],
  ['hr', 'talent acquisition', 'Talent Acquisition Partner – Workforce Program & Pipelines'],
  ['hr', 'people operations', 'People Operations Coordinator'],
  ['hr', 'people ops', 'HR People Ops Intern'],
  ['hr', 'people partner', 'Senior People Partner – Engineering'],
  ['hr', 'head of people', 'Global Head of People & Culture'],
  ['hr', 'talent partner', 'Senior Talent Partner (German Speaking) (f/m/d)'],
  ['hr', 'hr', 'Recruiting Specialist & HR Administrator'],
  ['hr', 'hrbp', 'UN(1) HRBP DEVELOPPEMENT DES COMPETENCES ET PERFORMANCES - H/F'],
  ['hr', 'hr manager', 'HR Manager - Bangalore'],
  ['hr', 'hr generalist', '[Mid Level] HR Generalist - Bilingual General Affairs & HR Operations (17994-1)'],
  ['hr', 'payroll', 'Advisory | Accounting | Audit | Tax | Payroll'],
  ['hr', 'compensation', 'Compensation Analyst'],
  ['hr', 'employee relations', 'Employee Relations: Training & Development Internship'],
  ['hr', 'learning and development', 'HR Supervisor (Learning and Development)'],
  ['hr', 'hris', 'Senior Human Resources Officer - HRIS'],
  ['hr', 'hr business partner', 'Senior HR Business Partner'],
  ['hr', 'talent management', 'HR & Talent Management Intern'],
  ['mobile-dev', 'mobile developer', 'Mobile Developer'],
  ['mobile-dev', 'mobile engineer', 'Senior Mobile Engineer (React Native)'],
  ['mobile-dev', 'mobile app', 'Senior Mobile App Developer (Android)'],
  ['mobile-dev', 'mobile application', 'Mobile Application Developer - AI Finance Agent'],
  ['mobile-dev', 'ios', 'iOS Developer'],
  ['mobile-dev', 'android', 'Android Developer - AI Finance Agent'],
  ['mobile-dev', 'react native', 'Senior Mobile Engineer (React Native)'],
  ['mobile-dev', 'flutter', 'Flutter Engineer(iOS)'],
  ['mobile-dev', 'ios developer', 'iOS Developer'],
  ['mobile-dev', 'ios engineer', 'Senior iOS Engineer'],
  ['mobile-dev', 'android developer', 'Android Developer - AI Finance Agent'],
  ['mobile-dev', 'android engineer', 'Sr. Mobile Android Engineer'],
  ['data', 'data engineer', 'Snowflake Data Engineer'],
  ['data', 'data scientist', 'Data Scientist'],
  ['data', 'data analyst', 'Data Analyst'],
  ['data', 'data analytics', 'Senior Fullstack Software Engineer - Data Analytics'],
  ['data', 'data science', 'Data Science Internship'],
  ['data', 'data architect', 'Data Architect, Google Cloud Platform (GCP)'],
  ['data', 'data warehouse', 'Senior Incorta Techno-Functional Oracle EBS Consultant (Reporting, Data Warehouse & Leadership)'],
  ['data', 'data platform', 'Staff Product Manager, Data Platform'],
  ['data', 'big data', 'Senior Big Data Engineer'],
  ['data', 'database administrator', 'Database Administrator'],
  ['data', 'database engineer', 'Senior Database Engineer – SQL Server'],
  ['data', 'database developer', 'Oracle Database Developer (ADB-S / OCI)'],
  ['data', 'dba', 'Ingénieur(e) DBA / Base de données - Aéroline - Toulouse'],
  ['data', 'analytics manager', 'Assistant HR Data Engineering & Analytics Manager'],
  ['data', 'analytics engineer', 'Senior Analytics Engineer'],
  ['data', 'business intelligence', 'Business Intelligence Analyst (B2C)'],
  ['data', 'applied scientist', 'PhD Intern, AI Applied Scientist (2027)'],
  ['data', 'machine learning scientist', 'Machine Learning Scientist, Generative Molecular Design (Material Discovery)'],
  ['data', 'analytics', 'Associate Director, Analytics Modelling Services, UK'],
  ['data', 'product analyst', 'Senior Product Analyst'],
  ['data', 'reporting analyst', 'Insurance Statistical Reporting Analyst'],
  ['data', 'bi developer', 'Senior Power BI Developer'],
  ['data', 'bi analyst', 'BI Analyst Intern'],
  ['data', 'power bi', 'Senior Power BI Developer'],
  ['data', 'tableau', 'BI Full Stack Developer - Tableau'],
  ['data-science', 'data scientist', 'Data Scientist'],
  ['data-science', 'data science', 'Data Science Internship'],
  ['data-science', 'applied scientist', 'PhD Intern, AI Applied Scientist (2027)'],
  ['data-science', 'machine learning scientist', 'Machine Learning Scientist, Generative Molecular Design (Material Discovery)'],
  ['data-science', 'data engineer', 'Snowflake Data Engineer'],
  ['data-science', 'data analyst', 'Data Analyst'],
  ['data-science', 'data analytics', 'Senior Fullstack Software Engineer - Data Analytics'],
  ['data-science', 'data architect', 'Data Architect, Google Cloud Platform (GCP)'],
  ['data-science', 'data warehouse', 'Senior Incorta Techno-Functional Oracle EBS Consultant (Reporting, Data Warehouse & Leadership)'],
  ['data-science', 'data platform', 'Staff Product Manager, Data Platform'],
  ['data-science', 'big data', 'Senior Big Data Engineer'],
  ['data-science', 'database administrator', 'Database Administrator'],
  ['data-science', 'database engineer', 'Senior Database Engineer – SQL Server'],
  ['data-science', 'database developer', 'Oracle Database Developer (ADB-S / OCI)'],
  ['data-science', 'dba', 'Ingénieur(e) DBA / Base de données - Aéroline - Toulouse'],
  ['data-science', 'analytics manager', 'Assistant HR Data Engineering & Analytics Manager'],
  ['data-science', 'analytics engineer', 'Senior Analytics Engineer'],
  ['data-science', 'business intelligence', 'Business Intelligence Analyst (B2C)'],
  ['data-science', 'analytics', 'Associate Director, Analytics Modelling Services, UK'],
  ['data-science', 'product analyst', 'Senior Product Analyst'],
  ['data-science', 'reporting analyst', 'Insurance Statistical Reporting Analyst'],
  ['data-science', 'bi developer', 'Senior Power BI Developer'],
  ['data-science', 'bi analyst', 'BI Analyst Intern'],
  ['data-science', 'power bi', 'Senior Power BI Developer'],
  ['data-science', 'tableau', 'BI Full Stack Developer - Tableau'],
  ['analytics', 'analytics', 'Associate Director, Analytics Modelling Services, UK'],
  ['analytics', 'analytics engineer', 'Senior Analytics Engineer'],
  ['analytics', 'product analyst', 'Senior Product Analyst'],
  ['analytics', 'business intelligence', 'Business Intelligence Analyst (B2C)'],
  ['analytics', 'reporting analyst', 'Insurance Statistical Reporting Analyst'],
  ['analytics', 'data engineer', 'Snowflake Data Engineer'],
  ['analytics', 'data scientist', 'Data Scientist'],
  ['analytics', 'data analyst', 'Data Analyst'],
  ['analytics', 'data analytics', 'Senior Fullstack Software Engineer - Data Analytics'],
  ['analytics', 'data science', 'Data Science Internship'],
  ['analytics', 'data architect', 'Data Architect, Google Cloud Platform (GCP)'],
  ['analytics', 'data warehouse', 'Senior Incorta Techno-Functional Oracle EBS Consultant (Reporting, Data Warehouse & Leadership)'],
  ['analytics', 'data platform', 'Staff Product Manager, Data Platform'],
  ['analytics', 'big data', 'Senior Big Data Engineer'],
  ['analytics', 'database administrator', 'Database Administrator'],
  ['analytics', 'database engineer', 'Senior Database Engineer – SQL Server'],
  ['analytics', 'database developer', 'Oracle Database Developer (ADB-S / OCI)'],
  ['analytics', 'dba', 'Ingénieur(e) DBA / Base de données - Aéroline - Toulouse'],
  ['analytics', 'analytics manager', 'Assistant HR Data Engineering & Analytics Manager'],
  ['analytics', 'applied scientist', 'PhD Intern, AI Applied Scientist (2027)'],
  ['analytics', 'machine learning scientist', 'Machine Learning Scientist, Generative Molecular Design (Material Discovery)'],
  ['analytics', 'bi developer', 'Senior Power BI Developer'],
  ['analytics', 'bi analyst', 'BI Analyst Intern'],
  ['analytics', 'power bi', 'Senior Power BI Developer'],
  ['analytics', 'tableau', 'BI Full Stack Developer - Tableau'],
  ['business-intelligence', 'business intelligence', 'Business Intelligence Analyst (B2C)'],
  ['business-intelligence', 'bi developer', 'Senior Power BI Developer'],
  ['business-intelligence', 'bi analyst', 'BI Analyst Intern'],
  ['business-intelligence', 'power bi', 'Senior Power BI Developer'],
  ['business-intelligence', 'tableau', 'BI Full Stack Developer - Tableau'],
  ['business-intelligence', 'data engineer', 'Snowflake Data Engineer'],
  ['business-intelligence', 'data scientist', 'Data Scientist'],
  ['business-intelligence', 'data analyst', 'Data Analyst'],
  ['business-intelligence', 'data analytics', 'Senior Fullstack Software Engineer - Data Analytics'],
  ['business-intelligence', 'data science', 'Data Science Internship'],
  ['business-intelligence', 'data architect', 'Data Architect, Google Cloud Platform (GCP)'],
  ['business-intelligence', 'data warehouse', 'Senior Incorta Techno-Functional Oracle EBS Consultant (Reporting, Data Warehouse & Leadership)'],
  ['business-intelligence', 'data platform', 'Staff Product Manager, Data Platform'],
  ['business-intelligence', 'big data', 'Senior Big Data Engineer'],
  ['business-intelligence', 'database administrator', 'Database Administrator'],
  ['business-intelligence', 'database engineer', 'Senior Database Engineer – SQL Server'],
  ['business-intelligence', 'database developer', 'Oracle Database Developer (ADB-S / OCI)'],
  ['business-intelligence', 'dba', 'Ingénieur(e) DBA / Base de données - Aéroline - Toulouse'],
  ['business-intelligence', 'analytics manager', 'Assistant HR Data Engineering & Analytics Manager'],
  ['business-intelligence', 'analytics engineer', 'Senior Analytics Engineer'],
  ['business-intelligence', 'applied scientist', 'PhD Intern, AI Applied Scientist (2027)'],
  ['business-intelligence', 'machine learning scientist', 'Machine Learning Scientist, Generative Molecular Design (Material Discovery)'],
  ['business-intelligence', 'analytics', 'Associate Director, Analytics Modelling Services, UK'],
  ['business-intelligence', 'product analyst', 'Senior Product Analyst'],
  ['business-intelligence', 'reporting analyst', 'Insurance Statistical Reporting Analyst'],
  ['bi', 'business intelligence', 'Business Intelligence Analyst (B2C)'],
  ['bi', 'bi developer', 'Senior Power BI Developer'],
  ['bi', 'bi analyst', 'BI Analyst Intern'],
  ['bi', 'power bi', 'Senior Power BI Developer'],
  ['bi', 'tableau', 'BI Full Stack Developer - Tableau'],
  ['bi', 'data engineer', 'Snowflake Data Engineer'],
  ['bi', 'data scientist', 'Data Scientist'],
  ['bi', 'data analyst', 'Data Analyst'],
  ['bi', 'data analytics', 'Senior Fullstack Software Engineer - Data Analytics'],
  ['bi', 'data science', 'Data Science Internship'],
  ['bi', 'data architect', 'Data Architect, Google Cloud Platform (GCP)'],
  ['bi', 'data warehouse', 'Senior Incorta Techno-Functional Oracle EBS Consultant (Reporting, Data Warehouse & Leadership)'],
  ['bi', 'data platform', 'Staff Product Manager, Data Platform'],
  ['bi', 'big data', 'Senior Big Data Engineer'],
  ['bi', 'database administrator', 'Database Administrator'],
  ['bi', 'database engineer', 'Senior Database Engineer – SQL Server'],
  ['bi', 'database developer', 'Oracle Database Developer (ADB-S / OCI)'],
  ['bi', 'dba', 'Ingénieur(e) DBA / Base de données - Aéroline - Toulouse'],
  ['bi', 'analytics manager', 'Assistant HR Data Engineering & Analytics Manager'],
  ['bi', 'analytics engineer', 'Senior Analytics Engineer'],
  ['bi', 'applied scientist', 'PhD Intern, AI Applied Scientist (2027)'],
  ['bi', 'machine learning scientist', 'Machine Learning Scientist, Generative Molecular Design (Material Discovery)'],
  ['bi', 'analytics', 'Associate Director, Analytics Modelling Services, UK'],
  ['bi', 'product analyst', 'Senior Product Analyst'],
  ['bi', 'reporting analyst', 'Insurance Statistical Reporting Analyst'],
  ['security', 'security engineer', 'Information Security Engineer'],
  ['security', 'security analyst', 'Senior Information Security Analyst'],
  ['security', 'security architect', 'Application Security Architect'],
  ['security', 'security specialist', 'Product Security Specialist'],
  ['security', 'security operations', 'Senior Security Operations Engineer'],
  ['security', 'security consultant', 'Security Consultant - Partnerships'],
  ['security', 'cybersecurity', 'Managing Consultant Cybersecurity'],
  ['security', 'cyber security', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['security', 'cyber defense', 'Cyber Defense Engineer| St. Louis, MO (100% Onsite or Weekly Travel Required)'],
  ['security', 'cyber defence', 'Senior Security Engineer, Cyber Defence Operations'],
  ['security', 'cyber', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['security', 'infosec', 'InfoSec Engineer'],
  ['security', 'appsec', 'Application Security Engineer AppSec'],
  ['security', 'soc analyst', 'L3 SOC Analyst - Brussels'],
  ['security', 'threat intelligence', 'Senior Threat Intelligence Researcher'],
  ['security', 'vulnerability', 'Software Vulnerability Analyst'],
  ['security', 'penetration test', 'Penetration Test Engineer Sr - (R-00135)'],
  ['security', 'information security', 'Information Security Engineer'],
  ['security', 'application security', 'Sr. Application Security Engineer'],
  ['security', 'threat', 'Staff Software Engineer - Identity and Threat Protection'],
  ['security', 'red team', 'Red Team Tester'],
  ['security', 'blue team', 'Analista Sênior de Cybersegurança - Blue Team'],
  ['infosec', 'infosec', 'InfoSec Engineer'],
  ['infosec', 'information security', 'Information Security Engineer'],
  ['infosec', 'security engineer', 'Information Security Engineer'],
  ['infosec', 'security analyst', 'Senior Information Security Analyst'],
  ['infosec', 'security architect', 'Application Security Architect'],
  ['infosec', 'security specialist', 'Product Security Specialist'],
  ['infosec', 'security operations', 'Senior Security Operations Engineer'],
  ['infosec', 'security consultant', 'Security Consultant - Partnerships'],
  ['infosec', 'cybersecurity', 'Managing Consultant Cybersecurity'],
  ['infosec', 'cyber security', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['infosec', 'cyber defense', 'Cyber Defense Engineer| St. Louis, MO (100% Onsite or Weekly Travel Required)'],
  ['infosec', 'cyber defence', 'Senior Security Engineer, Cyber Defence Operations'],
  ['infosec', 'cyber', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['infosec', 'appsec', 'Application Security Engineer AppSec'],
  ['infosec', 'soc analyst', 'L3 SOC Analyst - Brussels'],
  ['infosec', 'threat intelligence', 'Senior Threat Intelligence Researcher'],
  ['infosec', 'vulnerability', 'Software Vulnerability Analyst'],
  ['infosec', 'penetration test', 'Penetration Test Engineer Sr - (R-00135)'],
  ['infosec', 'application security', 'Sr. Application Security Engineer'],
  ['infosec', 'threat', 'Staff Software Engineer - Identity and Threat Protection'],
  ['infosec', 'red team', 'Red Team Tester'],
  ['infosec', 'blue team', 'Analista Sênior de Cybersegurança - Blue Team'],
  ['appsec', 'appsec', 'Application Security Engineer AppSec'],
  ['appsec', 'application security', 'Sr. Application Security Engineer'],
  ['appsec', 'security engineer', 'Information Security Engineer'],
  ['appsec', 'security analyst', 'Senior Information Security Analyst'],
  ['appsec', 'security architect', 'Application Security Architect'],
  ['appsec', 'security specialist', 'Product Security Specialist'],
  ['appsec', 'security operations', 'Senior Security Operations Engineer'],
  ['appsec', 'security consultant', 'Security Consultant - Partnerships'],
  ['appsec', 'cybersecurity', 'Managing Consultant Cybersecurity'],
  ['appsec', 'cyber security', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['appsec', 'cyber defense', 'Cyber Defense Engineer| St. Louis, MO (100% Onsite or Weekly Travel Required)'],
  ['appsec', 'cyber defence', 'Senior Security Engineer, Cyber Defence Operations'],
  ['appsec', 'cyber', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['appsec', 'infosec', 'InfoSec Engineer'],
  ['appsec', 'soc analyst', 'L3 SOC Analyst - Brussels'],
  ['appsec', 'threat intelligence', 'Senior Threat Intelligence Researcher'],
  ['appsec', 'vulnerability', 'Software Vulnerability Analyst'],
  ['appsec', 'penetration test', 'Penetration Test Engineer Sr - (R-00135)'],
  ['appsec', 'information security', 'Information Security Engineer'],
  ['appsec', 'threat', 'Staff Software Engineer - Identity and Threat Protection'],
  ['appsec', 'red team', 'Red Team Tester'],
  ['appsec', 'blue team', 'Analista Sênior de Cybersegurança - Blue Team'],
  ['mobile', 'mobile developer', 'Mobile Developer'],
  ['mobile', 'mobile engineer', 'Senior Mobile Engineer (React Native)'],
  ['mobile', 'mobile app', 'Senior Mobile App Developer (Android)'],
  ['mobile', 'mobile application', 'Mobile Application Developer - AI Finance Agent'],
  ['mobile', 'ios developer', 'iOS Developer'],
  ['mobile', 'android developer', 'Android Developer - AI Finance Agent'],
  ['mobile', 'android', 'Android Developer - AI Finance Agent'],
  ['mobile', 'ios', 'iOS Developer'],
  ['mobile', 'react native', 'Senior Mobile Engineer (React Native)'],
  ['mobile', 'flutter', 'Flutter Engineer(iOS)'],
  ['mobile', 'ios engineer', 'Senior iOS Engineer'],
  ['mobile', 'android engineer', 'Sr. Mobile Android Engineer'],
  ['ios', 'ios developer', 'iOS Developer'],
  ['ios', 'ios engineer', 'Senior iOS Engineer'],
  ['ios', 'ios', 'iOS Developer'],
  ['ios', 'mobile developer', 'Mobile Developer'],
  ['ios', 'mobile engineer', 'Senior Mobile Engineer (React Native)'],
  ['ios', 'mobile app', 'Senior Mobile App Developer (Android)'],
  ['ios', 'mobile application', 'Mobile Application Developer - AI Finance Agent'],
  ['ios', 'android', 'Android Developer - AI Finance Agent'],
  ['ios', 'react native', 'Senior Mobile Engineer (React Native)'],
  ['ios', 'flutter', 'Flutter Engineer(iOS)'],
  ['ios', 'android developer', 'Android Developer - AI Finance Agent'],
  ['ios', 'android engineer', 'Sr. Mobile Android Engineer'],
  ['android', 'android developer', 'Android Developer - AI Finance Agent'],
  ['android', 'android engineer', 'Sr. Mobile Android Engineer'],
  ['android', 'android', 'Android Developer - AI Finance Agent'],
  ['android', 'mobile developer', 'Mobile Developer'],
  ['android', 'mobile engineer', 'Senior Mobile Engineer (React Native)'],
  ['android', 'mobile app', 'Senior Mobile App Developer (Android)'],
  ['android', 'mobile application', 'Mobile Application Developer - AI Finance Agent'],
  ['android', 'ios', 'iOS Developer'],
  ['android', 'react native', 'Senior Mobile Engineer (React Native)'],
  ['android', 'flutter', 'Flutter Engineer(iOS)'],
  ['android', 'ios developer', 'iOS Developer'],
  ['android', 'ios engineer', 'Senior iOS Engineer'],
  ['flutter', 'flutter', 'Flutter Engineer(iOS)'],
  ['flutter', 'mobile developer', 'Mobile Developer'],
  ['flutter', 'mobile engineer', 'Senior Mobile Engineer (React Native)'],
  ['flutter', 'mobile app', 'Senior Mobile App Developer (Android)'],
  ['flutter', 'mobile application', 'Mobile Application Developer - AI Finance Agent'],
  ['flutter', 'ios', 'iOS Developer'],
  ['flutter', 'android', 'Android Developer - AI Finance Agent'],
  ['flutter', 'react native', 'Senior Mobile Engineer (React Native)'],
  ['flutter', 'ios developer', 'iOS Developer'],
  ['flutter', 'ios engineer', 'Senior iOS Engineer'],
  ['flutter', 'android developer', 'Android Developer - AI Finance Agent'],
  ['flutter', 'android engineer', 'Sr. Mobile Android Engineer'],
  ['react-native', 'react native', 'Senior Mobile Engineer (React Native)'],
  ['react-native', 'mobile developer', 'Mobile Developer'],
  ['react-native', 'mobile engineer', 'Senior Mobile Engineer (React Native)'],
  ['react-native', 'mobile app', 'Senior Mobile App Developer (Android)'],
  ['react-native', 'mobile application', 'Mobile Application Developer - AI Finance Agent'],
  ['react-native', 'ios', 'iOS Developer'],
  ['react-native', 'android', 'Android Developer - AI Finance Agent'],
  ['react-native', 'flutter', 'Flutter Engineer(iOS)'],
  ['react-native', 'ios developer', 'iOS Developer'],
  ['react-native', 'ios engineer', 'Senior iOS Engineer'],
  ['react-native', 'android developer', 'Android Developer - AI Finance Agent'],
  ['react-native', 'android engineer', 'Sr. Mobile Android Engineer'],
  // #2142 replaced the bare qualifier words here with the occupations. The four titles that used to sit on those
  // lines are the case FOR the change, not against it - each is a real row the chip was claiming - so they moved to
  // the GUARDS list below instead of being deleted. The occupations that carry the chip now:
  ['operations', 'operations manager', 'Operations Manager'],
  ['operations', 'ops manager', 'Ops & Finance Ops Manager'],
  ['operations', 'business operations', 'Business Operations Coordinator'],
  ['operations', 'revenue operations', 'Revenue Operations Manager  - Systems & Automation (m/f/d)'],
  ['operations', 'process improvement', 'Process Improvement Intern [Summer 2027]'],
  ['customer-support', 'customer support', 'Customer Support Specialist'],
  ['customer-support', 'customer service', 'Head of Customer Service & Experience'],
  ['customer-support', 'customer success', 'Customer Success Partner'],
  ['customer-support', 'customer experience', 'Sr Software Engineer- Customer Experience Intelligence (CXI)'],
  ['customer-support', 'technical support', 'Technical Support Specialist'],
  ['customer-support', 'support engineer', 'Junior IT Support Engineer'],
  ['customer-support', 'support specialist', 'Customer Support Specialist'],
  ['customer-support', 'support analyst', 'Support Analyst I'],
  ['customer-support', 'support agent', 'Field Support Agent (Night Shift)'],
  ['customer-support', 'support representative', 'Sales and Technical Support Representative'],
  ['customer-support', 'support', 'Customer Support Specialist'],
  ['customer-support', 'help desk', 'Help Desk Analyst III'],
  ['customer-support', 'call center', 'Call Center Representative'],
  ['customer-support', 'contact center', 'Contact Center Specialist'],
  ['customer-support', 'client support', 'Client Support Associate'],
  ['legal', 'legal', 'Legal Assistant'],
  // #2142: bare "compliance" reached 2,778 rows, 1,096 of them stored in another real category ("Compliance Testing
  // Engineer" is an engineer). The chip decides on the compliance occupations now.
  ['legal', 'compliance officer', 'Chief Compliance Officer'],
  ['legal', 'regulatory', 'Senior Regulatory Response Manager'],
  ['legal', 'paralegal', 'Paralegal III'],
  ['legal', 'counsel', 'Assistant Counsel to the Speaker of the Illinois House of Representatives'],
  ['legal', 'attorney', 'Immigration Attorney - EOIR'],
  ['legal', 'lawyer', 'Knowledge Lawyer- Fintech'],
  ['legal', 'contracts manager', 'Finance and Contracts Manager'],
  ['legal', 'contract manager', 'Senior Associate (Contract Manager)'],
  ['healthcare', 'healthcare', 'Federal Healthcare Programs Subject Matter Expert'],
  ['healthcare', 'health', 'Weekend Physical Therapist, (PT) - Home Health'],
  ['healthcare', 'clinical', 'Licensed Independent Clinical Social Worker (LICSW)'],
  ['healthcare', 'medical', 'Medical Assistant - Priority Care'],
  ['healthcare', 'nurse', 'Full-Time Nurse Faculty'],
  ['healthcare', 'nursing', 'Nursing Assistant - C2/6 Intermediate Care Unit, 60% Evening/Night'],
  ['healthcare', 'pharma', 'Automation & Monitoring Engineer | Pharma (Hybrid)'],
  ['healthcare', 'pharmaceutical', 'Pharmaceutical Sales - Oncology'],
  ['healthcare', 'biotech', 'Manager/Associate Director, Clinical Data Management - Oncology Biotech'],
  ['healthcare', 'patient', 'Prior Authorization, Insurance & Patient Support'],
  ['healthcare', 'physician', 'Prescribing Nurse Practitioner or Physician Assistant - 1099 Contractor - Lancaster, Pennsylvania'],
  ['healthcare', 'hospital', 'Clinical Exercise Physiologist - PRN - Heart Hospital'],
  ['healthcare', 'therapist', 'Weekend Physical Therapist, (PT) - Home Health'],
  ['ai', 'ai', 'AI Transformation Lead'],
  ['ai', 'artificial intelligence', '2026-02-A Artificial Intelligence Engineer'],
  ['ai', 'machine learning', 'Staff Machine Learning Engineer'],
  ['ai', 'deep learning', 'Deep Learning Researcher | Trading Team'],
  ['ai', 'llm', 'AI Engineering Internship: LLM-Powered Document Migration'],
  ['ai', 'nlp', 'Staff Data Scientist | NLP'],
  ['ai', 'generative ai', 'Senior/Staff Machine Learning Engineer, Generative AI'],
  ['ai', 'genai', 'Senior/Staff Machine Learning Research Engineer, General Agents, Enterprise GenAI'],
  ['ai', 'gen ai', 'Staff Software Engineer, Full Stack - Gen AI'],
  ['ai', 'computer vision', 'Senior Computer Vision Engineer, Embodied AI'],
  ['ai', 'mlops', 'MLOps / DevOps Engineer – AI Infrastructure'],
  ['ai', 'ai engineer', 'AI Engineer, SAP Commerce'],
  ['ai', 'ai researcher', 'AI Researcher'],
  ['ai', 'ai scientist', 'AI Scientist'],
  ['ai', 'ai developer', 'Senior Software Engineer, AI Developer Experience'],
  ['ai', 'ml engineer', 'Senior Applied ML Engineer, Evals & Data'],
  ['ai-ml', 'ai', 'AI Transformation Lead'],
  ['ai-ml', 'artificial intelligence', '2026-02-A Artificial Intelligence Engineer'],
  ['ai-ml', 'machine learning', 'Staff Machine Learning Engineer'],
  ['ai-ml', 'deep learning', 'Deep Learning Researcher | Trading Team'],
  ['ai-ml', 'llm', 'AI Engineering Internship: LLM-Powered Document Migration'],
  ['ai-ml', 'nlp', 'Staff Data Scientist | NLP'],
  ['ai-ml', 'generative ai', 'Senior/Staff Machine Learning Engineer, Generative AI'],
  ['ai-ml', 'genai', 'Senior/Staff Machine Learning Research Engineer, General Agents, Enterprise GenAI'],
  ['ai-ml', 'gen ai', 'Staff Software Engineer, Full Stack - Gen AI'],
  ['ai-ml', 'computer vision', 'Senior Computer Vision Engineer, Embodied AI'],
  ['ai-ml', 'mlops', 'MLOps / DevOps Engineer – AI Infrastructure'],
  ['ai-ml', 'ai engineer', 'AI Engineer, SAP Commerce'],
  ['ai-ml', 'ai researcher', 'AI Researcher'],
  ['ai-ml', 'ai scientist', 'AI Scientist'],
  ['ai-ml', 'ai developer', 'Senior Software Engineer, AI Developer Experience'],
  ['ai-ml', 'ml engineer', 'Senior Applied ML Engineer, Evals & Data'],
  ['data-analytics', 'data engineer', 'Snowflake Data Engineer'],
  ['data-analytics', 'data scientist', 'Data Scientist'],
  ['data-analytics', 'data analyst', 'Data Analyst'],
  ['data-analytics', 'data analytics', 'Senior Fullstack Software Engineer - Data Analytics'],
  ['data-analytics', 'data science', 'Data Science Internship'],
  ['data-analytics', 'data architect', 'Data Architect, Google Cloud Platform (GCP)'],
  ['data-analytics', 'data warehouse', 'Senior Incorta Techno-Functional Oracle EBS Consultant (Reporting, Data Warehouse & Leadership)'],
  ['data-analytics', 'data platform', 'Staff Product Manager, Data Platform'],
  ['data-analytics', 'big data', 'Senior Big Data Engineer'],
  ['data-analytics', 'database administrator', 'Database Administrator'],
  ['data-analytics', 'database engineer', 'Senior Database Engineer – SQL Server'],
  ['data-analytics', 'database developer', 'Oracle Database Developer (ADB-S / OCI)'],
  ['data-analytics', 'dba', 'Ingénieur(e) DBA / Base de données - Aéroline - Toulouse'],
  ['data-analytics', 'analytics manager', 'Assistant HR Data Engineering & Analytics Manager'],
  ['data-analytics', 'analytics engineer', 'Senior Analytics Engineer'],
  ['data-analytics', 'business intelligence', 'Business Intelligence Analyst (B2C)'],
  ['data-analytics', 'applied scientist', 'PhD Intern, AI Applied Scientist (2027)'],
  ['data-analytics', 'machine learning scientist', 'Machine Learning Scientist, Generative Molecular Design (Material Discovery)'],
  ['data-analytics', 'analytics', 'Associate Director, Analytics Modelling Services, UK'],
  ['data-analytics', 'product analyst', 'Senior Product Analyst'],
  ['data-analytics', 'reporting analyst', 'Insurance Statistical Reporting Analyst'],
  ['data-analytics', 'bi developer', 'Senior Power BI Developer'],
  ['data-analytics', 'bi analyst', 'BI Analyst Intern'],
  ['data-analytics', 'power bi', 'Senior Power BI Developer'],
  ['data-analytics', 'tableau', 'BI Full Stack Developer - Tableau'],
  ['hr-talent', 'recruiter', 'Recruiter, Data Center Infrastructure'],
  ['hr-talent', 'recruiting', 'Recruiting Specialist & HR Administrator'],
  ['hr-talent', 'talent acquisition', 'Talent Acquisition Partner – Workforce Program & Pipelines'],
  ['hr-talent', 'talent partner', 'Senior Talent Partner (German Speaking) (f/m/d)'],
  ['hr-talent', 'people operations', 'People Operations Coordinator'],
  ['hr-talent', 'hr business partner', 'Senior HR Business Partner'],
  ['hr-talent', 'human resources', 'Assistant Human Resources Manager - Splendido, A Belmond Hotel Portofino'],
  ['hr-talent', 'human resource', 'RELOCATION: Senior Bilingual Human Resource Business Partner'],
  ['hr-talent', 'recruitment', 'Investor Recruitment Associate | Polish speaking'],
  ['hr-talent', 'people ops', 'HR People Ops Intern'],
  ['hr-talent', 'people partner', 'Senior People Partner – Engineering'],
  ['hr-talent', 'head of people', 'Global Head of People & Culture'],
  ['hr-talent', 'hr', 'Recruiting Specialist & HR Administrator'],
  ['hr-talent', 'hrbp', 'UN(1) HRBP DEVELOPPEMENT DES COMPETENCES ET PERFORMANCES - H/F'],
  ['hr-talent', 'hr manager', 'HR Manager - Bangalore'],
  ['hr-talent', 'hr generalist', '[Mid Level] HR Generalist - Bilingual General Affairs & HR Operations (17994-1)'],
  ['hr-talent', 'payroll', 'Advisory | Accounting | Audit | Tax | Payroll'],
  ['hr-talent', 'compensation', 'Compensation Analyst'],
  ['hr-talent', 'employee relations', 'Employee Relations: Training & Development Internship'],
  ['hr-talent', 'learning and development', 'HR Supervisor (Learning and Development)'],
  ['hr-talent', 'hris', 'Senior Human Resources Officer - HRIS'],
  ['hr-talent', 'talent management', 'HR & Talent Management Intern'],
  ['recruiting', 'recruiter', 'Recruiter, Data Center Infrastructure'],
  ['recruiting', 'recruiting', 'Recruiting Specialist & HR Administrator'],
  ['recruiting', 'recruitment', 'Investor Recruitment Associate | Polish speaking'],
  ['recruiting', 'talent acquisition', 'Talent Acquisition Partner – Workforce Program & Pipelines'],
  ['recruiting', 'human resources', 'Assistant Human Resources Manager - Splendido, A Belmond Hotel Portofino'],
  ['recruiting', 'human resource', 'RELOCATION: Senior Bilingual Human Resource Business Partner'],
  ['recruiting', 'people operations', 'People Operations Coordinator'],
  ['recruiting', 'people ops', 'HR People Ops Intern'],
  ['recruiting', 'people partner', 'Senior People Partner – Engineering'],
  ['recruiting', 'head of people', 'Global Head of People & Culture'],
  ['recruiting', 'talent partner', 'Senior Talent Partner (German Speaking) (f/m/d)'],
  ['recruiting', 'hr', 'Recruiting Specialist & HR Administrator'],
  ['recruiting', 'hrbp', 'UN(1) HRBP DEVELOPPEMENT DES COMPETENCES ET PERFORMANCES - H/F'],
  ['recruiting', 'hr manager', 'HR Manager - Bangalore'],
  ['recruiting', 'hr generalist', '[Mid Level] HR Generalist - Bilingual General Affairs & HR Operations (17994-1)'],
  ['recruiting', 'payroll', 'Advisory | Accounting | Audit | Tax | Payroll'],
  ['recruiting', 'compensation', 'Compensation Analyst'],
  ['recruiting', 'employee relations', 'Employee Relations: Training & Development Internship'],
  ['recruiting', 'learning and development', 'HR Supervisor (Learning and Development)'],
  ['recruiting', 'hris', 'Senior Human Resources Officer - HRIS'],
  ['recruiting', 'hr business partner', 'Senior HR Business Partner'],
  ['recruiting', 'talent management', 'HR & Talent Management Intern'],
  ['talent', 'talent acquisition', 'Talent Acquisition Partner – Workforce Program & Pipelines'],
  ['talent', 'talent partner', 'Senior Talent Partner (German Speaking) (f/m/d)'],
  ['talent', 'talent management', 'HR & Talent Management Intern'],
  ['talent', 'human resources', 'Assistant Human Resources Manager - Splendido, A Belmond Hotel Portofino'],
  ['talent', 'human resource', 'RELOCATION: Senior Bilingual Human Resource Business Partner'],
  ['talent', 'recruiter', 'Recruiter, Data Center Infrastructure'],
  ['talent', 'recruiting', 'Recruiting Specialist & HR Administrator'],
  ['talent', 'recruitment', 'Investor Recruitment Associate | Polish speaking'],
  ['talent', 'people operations', 'People Operations Coordinator'],
  ['talent', 'people ops', 'HR People Ops Intern'],
  ['talent', 'people partner', 'Senior People Partner – Engineering'],
  ['talent', 'head of people', 'Global Head of People & Culture'],
  ['talent', 'hr', 'Recruiting Specialist & HR Administrator'],
  ['talent', 'hrbp', 'UN(1) HRBP DEVELOPPEMENT DES COMPETENCES ET PERFORMANCES - H/F'],
  ['talent', 'hr manager', 'HR Manager - Bangalore'],
  ['talent', 'hr generalist', '[Mid Level] HR Generalist - Bilingual General Affairs & HR Operations (17994-1)'],
  ['talent', 'payroll', 'Advisory | Accounting | Audit | Tax | Payroll'],
  ['talent', 'compensation', 'Compensation Analyst'],
  ['talent', 'employee relations', 'Employee Relations: Training & Development Internship'],
  ['talent', 'learning and development', 'HR Supervisor (Learning and Development)'],
  ['talent', 'hris', 'Senior Human Resources Officer - HRIS'],
  ['talent', 'hr business partner', 'Senior HR Business Partner'],
  ['people', 'people operations', 'People Operations Coordinator'],
  ['people', 'people ops', 'HR People Ops Intern'],
  ['people', 'people partner', 'Senior People Partner – Engineering'],
  ['people', 'head of people', 'Global Head of People & Culture'],
  ['people', 'human resources', 'Assistant Human Resources Manager - Splendido, A Belmond Hotel Portofino'],
  ['people', 'human resource', 'RELOCATION: Senior Bilingual Human Resource Business Partner'],
  ['people', 'recruiter', 'Recruiter, Data Center Infrastructure'],
  ['people', 'recruiting', 'Recruiting Specialist & HR Administrator'],
  ['people', 'recruitment', 'Investor Recruitment Associate | Polish speaking'],
  ['people', 'talent acquisition', 'Talent Acquisition Partner – Workforce Program & Pipelines'],
  ['people', 'talent partner', 'Senior Talent Partner (German Speaking) (f/m/d)'],
  ['people', 'hr', 'Recruiting Specialist & HR Administrator'],
  ['people', 'hrbp', 'UN(1) HRBP DEVELOPPEMENT DES COMPETENCES ET PERFORMANCES - H/F'],
  ['people', 'hr manager', 'HR Manager - Bangalore'],
  ['people', 'hr generalist', '[Mid Level] HR Generalist - Bilingual General Affairs & HR Operations (17994-1)'],
  ['people', 'payroll', 'Advisory | Accounting | Audit | Tax | Payroll'],
  ['people', 'compensation', 'Compensation Analyst'],
  ['people', 'employee relations', 'Employee Relations: Training & Development Internship'],
  ['people', 'learning and development', 'HR Supervisor (Learning and Development)'],
  ['people', 'hris', 'Senior Human Resources Officer - HRIS'],
  ['people', 'hr business partner', 'Senior HR Business Partner'],
  ['people', 'talent management', 'HR & Talent Management Intern'],
  ['supply-chain', 'supply chain', 'Sr. Product Manager - Tech, RL Supply Chain, Amazon Leo'],
  ['supply-chain', 'logistics', 'Logistics Support'],
  ['supply-chain', 'procurement', 'Oracle Cloud Procurement, Leader'],
  ['supply-chain', 'sourcing', 'Director-Strategic Sourcing'],
  ['supply-chain', 'inventory', 'Inventory Control Associate'],
  ['supply-chain', 'warehouse', 'Warehouse Coordinator'],
  ['supply-chain', 'fulfilment', 'Manager-  Fulfilment & Experience'],
  ['supply-chain', 'fulfillment', 'Fulfillment Buyer (Datacenter)'],
  ['supply-chain', 'distribution center', 'Distribution Center Associate'],
  ['supply-chain', 'transportation', 'Registered Nurse (RN) - Ground Transportation - Night'],
  ['supply-chain', 'freight', 'Freight Dispatchers Wanted (Experienced & Entry-Level) – Work From Home & Earn $8,000 to $15,000+ Per Month'],
  ['supply-chain', 'fleet', 'Mobile Fleet Mechanic'],
  ['supply-chain', 'dispatch', 'Crisis Dispatch Representative'],
  ['supply-chain', 'driver', 'Valet Driver'],
  ['supply-chain', 'cdl', 'Regional CDL A Run--Typically Home Daily'],
  ['warehouse', 'warehouse', 'Warehouse Coordinator'],
  ['warehouse', 'fulfilment', 'Manager-  Fulfilment & Experience'],
  ['warehouse', 'fulfillment', 'Fulfillment Buyer (Datacenter)'],
  ['warehouse', 'distribution center', 'Distribution Center Associate'],
  ['warehouse', 'logistics', 'Logistics Support'],
  ['warehouse', 'supply chain', 'Sr. Product Manager - Tech, RL Supply Chain, Amazon Leo'],
  ['warehouse', 'procurement', 'Oracle Cloud Procurement, Leader'],
  ['warehouse', 'sourcing', 'Director-Strategic Sourcing'],
  ['warehouse', 'inventory', 'Inventory Control Associate'],
  ['warehouse', 'transportation', 'Registered Nurse (RN) - Ground Transportation - Night'],
  ['warehouse', 'freight', 'Freight Dispatchers Wanted (Experienced & Entry-Level) – Work From Home & Earn $8,000 to $15,000+ Per Month'],
  ['warehouse', 'fleet', 'Mobile Fleet Mechanic'],
  ['warehouse', 'dispatch', 'Crisis Dispatch Representative'],
  ['warehouse', 'driver', 'Valet Driver'],
  ['warehouse', 'cdl', 'Regional CDL A Run--Typically Home Daily'],
  ['transportation', 'transportation', 'Registered Nurse (RN) - Ground Transportation - Night'],
  ['transportation', 'freight', 'Freight Dispatchers Wanted (Experienced & Entry-Level) – Work From Home & Earn $8,000 to $15,000+ Per Month'],
  ['transportation', 'fleet', 'Mobile Fleet Mechanic'],
  ['transportation', 'dispatch', 'Crisis Dispatch Representative'],
  ['transportation', 'logistics', 'Logistics Support'],
  ['transportation', 'warehouse', 'Warehouse Coordinator'],
  ['transportation', 'supply chain', 'Sr. Product Manager - Tech, RL Supply Chain, Amazon Leo'],
  ['transportation', 'procurement', 'Oracle Cloud Procurement, Leader'],
  ['transportation', 'sourcing', 'Director-Strategic Sourcing'],
  ['transportation', 'inventory', 'Inventory Control Associate'],
  ['transportation', 'fulfilment', 'Manager-  Fulfilment & Experience'],
  ['transportation', 'fulfillment', 'Fulfillment Buyer (Datacenter)'],
  ['transportation', 'distribution center', 'Distribution Center Associate'],
  ['transportation', 'driver', 'Valet Driver'],
  ['transportation', 'cdl', 'Regional CDL A Run--Typically Home Daily'],
  ['driving', 'driver', 'Valet Driver'],
  ['driving', 'cdl', 'Regional CDL A Run--Typically Home Daily'],
  ['driving', 'logistics', 'Logistics Support'],
  ['driving', 'warehouse', 'Warehouse Coordinator'],
  ['driving', 'supply chain', 'Sr. Product Manager - Tech, RL Supply Chain, Amazon Leo'],
  ['driving', 'procurement', 'Oracle Cloud Procurement, Leader'],
  ['driving', 'sourcing', 'Director-Strategic Sourcing'],
  ['driving', 'inventory', 'Inventory Control Associate'],
  ['driving', 'fulfilment', 'Manager-  Fulfilment & Experience'],
  ['driving', 'fulfillment', 'Fulfillment Buyer (Datacenter)'],
  ['driving', 'distribution center', 'Distribution Center Associate'],
  ['driving', 'transportation', 'Registered Nurse (RN) - Ground Transportation - Night'],
  ['driving', 'freight', 'Freight Dispatchers Wanted (Experienced & Entry-Level) – Work From Home & Earn $8,000 to $15,000+ Per Month'],
  ['driving', 'fleet', 'Mobile Fleet Mechanic'],
  ['driving', 'dispatch', 'Crisis Dispatch Representative'],
  ['product-marketing', 'product marketing', 'Senior Product Marketing Manager'],
  ['product-marketing', 'go to market', 'People Partner, Go To Market'],
  ['product-marketing', 'gtm', 'Technical Product Manager, GTM'],
  ['product-marketing', 'marketing', 'Marketing Executive Digital & Growth - Remote Manila'],
  ['product-marketing', 'seo', 'Jr. SEO/AEO Growth Lead'],
  ['product-marketing', 'demand generation', 'Senior Demand Generation Marketing Manager – Integrated Campaigns'],
  ['product-marketing', 'social media', 'Social Media Manager, Dicey'],
  ['product-marketing', 'brand manager', 'Brand Manager Marketing TR'],
  ['product-marketing', 'content marketing', 'Content Marketing Manager'],
  ['product-marketing', 'growth marketing', 'Growth Marketing Manager (F/H)'],
  ['product-marketing', 'email marketing', 'Email Marketing Specialist'],
  ['product-marketing', 'growth manager', 'GTM & Pipeline Growth Manager'],
  ['product-marketing', 'growth engineer', 'Growth Engineer - Globalization'],
  ['product-marketing', 'performance marketing', 'Performance Marketing Specialist'],
  ['product-marketing', 'search engine optimization', 'Search Engine Optimization Account Manager'],
  ['product-marketing', 'content strategist', 'Content Strategist (Remote US)'],
  ['product-marketing', 'copywriter', 'Senior Copywriter – Culture & Brand'],
  ['growth', 'growth marketing', 'Growth Marketing Manager (F/H)'],
  ['growth', 'growth manager', 'GTM & Pipeline Growth Manager'],
  ['growth', 'growth engineer', 'Growth Engineer - Globalization'],
  ['growth', 'demand generation', 'Senior Demand Generation Marketing Manager – Integrated Campaigns'],
  ['growth', 'marketing', 'Marketing Executive Digital & Growth - Remote Manila'],
  ['growth', 'seo', 'Jr. SEO/AEO Growth Lead'],
  ['growth', 'social media', 'Social Media Manager, Dicey'],
  ['growth', 'brand manager', 'Brand Manager Marketing TR'],
  ['growth', 'content marketing', 'Content Marketing Manager'],
  ['growth', 'email marketing', 'Email Marketing Specialist'],
  ['growth', 'product marketing', 'Senior Product Marketing Manager'],
  ['growth', 'go to market', 'People Partner, Go To Market'],
  ['growth', 'gtm', 'Technical Product Manager, GTM'],
  ['growth', 'performance marketing', 'Performance Marketing Specialist'],
  ['growth', 'search engine optimization', 'Search Engine Optimization Account Manager'],
  ['growth', 'content strategist', 'Content Strategist (Remote US)'],
  ['growth', 'copywriter', 'Senior Copywriter – Culture & Brand'],
  ['growth-marketing', 'growth marketing', 'Growth Marketing Manager (F/H)'],
  ['growth-marketing', 'demand generation', 'Senior Demand Generation Marketing Manager – Integrated Campaigns'],
  ['growth-marketing', 'performance marketing', 'Performance Marketing Specialist'],
  ['growth-marketing', 'marketing', 'Marketing Executive Digital & Growth - Remote Manila'],
  ['growth-marketing', 'seo', 'Jr. SEO/AEO Growth Lead'],
  ['growth-marketing', 'social media', 'Social Media Manager, Dicey'],
  ['growth-marketing', 'brand manager', 'Brand Manager Marketing TR'],
  ['growth-marketing', 'content marketing', 'Content Marketing Manager'],
  ['growth-marketing', 'email marketing', 'Email Marketing Specialist'],
  ['growth-marketing', 'product marketing', 'Senior Product Marketing Manager'],
  ['growth-marketing', 'go to market', 'People Partner, Go To Market'],
  ['growth-marketing', 'gtm', 'Technical Product Manager, GTM'],
  ['growth-marketing', 'growth manager', 'GTM & Pipeline Growth Manager'],
  ['growth-marketing', 'growth engineer', 'Growth Engineer - Globalization'],
  ['growth-marketing', 'search engine optimization', 'Search Engine Optimization Account Manager'],
  ['growth-marketing', 'content strategist', 'Content Strategist (Remote US)'],
  ['growth-marketing', 'copywriter', 'Senior Copywriter – Culture & Brand'],
  ['seo', 'seo', 'Jr. SEO/AEO Growth Lead'],
  ['seo', 'search engine optimization', 'Search Engine Optimization Account Manager'],
  ['seo', 'content marketing', 'Content Marketing Manager'],
  ['seo', 'marketing', 'Marketing Executive Digital & Growth - Remote Manila'],
  ['seo', 'demand generation', 'Senior Demand Generation Marketing Manager – Integrated Campaigns'],
  ['seo', 'social media', 'Social Media Manager, Dicey'],
  ['seo', 'brand manager', 'Brand Manager Marketing TR'],
  ['seo', 'growth marketing', 'Growth Marketing Manager (F/H)'],
  ['seo', 'email marketing', 'Email Marketing Specialist'],
  ['seo', 'product marketing', 'Senior Product Marketing Manager'],
  ['seo', 'go to market', 'People Partner, Go To Market'],
  ['seo', 'gtm', 'Technical Product Manager, GTM'],
  ['seo', 'growth manager', 'GTM & Pipeline Growth Manager'],
  ['seo', 'growth engineer', 'Growth Engineer - Globalization'],
  ['seo', 'performance marketing', 'Performance Marketing Specialist'],
  ['seo', 'content strategist', 'Content Strategist (Remote US)'],
  ['seo', 'copywriter', 'Senior Copywriter – Culture & Brand'],
  ['content-marketing', 'content marketing', 'Content Marketing Manager'],
  ['content-marketing', 'content strategist', 'Content Strategist (Remote US)'],
  ['content-marketing', 'copywriter', 'Senior Copywriter – Culture & Brand'],
  ['content-marketing', 'marketing', 'Marketing Executive Digital & Growth - Remote Manila'],
  ['content-marketing', 'seo', 'Jr. SEO/AEO Growth Lead'],
  ['content-marketing', 'demand generation', 'Senior Demand Generation Marketing Manager – Integrated Campaigns'],
  ['content-marketing', 'social media', 'Social Media Manager, Dicey'],
  ['content-marketing', 'brand manager', 'Brand Manager Marketing TR'],
  ['content-marketing', 'growth marketing', 'Growth Marketing Manager (F/H)'],
  ['content-marketing', 'email marketing', 'Email Marketing Specialist'],
  ['content-marketing', 'product marketing', 'Senior Product Marketing Manager'],
  ['content-marketing', 'go to market', 'People Partner, Go To Market'],
  ['content-marketing', 'gtm', 'Technical Product Manager, GTM'],
  ['content-marketing', 'growth manager', 'GTM & Pipeline Growth Manager'],
  ['content-marketing', 'growth engineer', 'Growth Engineer - Globalization'],
  ['content-marketing', 'performance marketing', 'Performance Marketing Specialist'],
  ['content-marketing', 'search engine optimization', 'Search Engine Optimization Account Manager'],
  ['cyber-security', 'security engineer', 'Information Security Engineer'],
  ['cyber-security', 'security analyst', 'Senior Information Security Analyst'],
  ['cyber-security', 'security architect', 'Application Security Architect'],
  ['cyber-security', 'security specialist', 'Product Security Specialist'],
  ['cyber-security', 'security operations', 'Senior Security Operations Engineer'],
  ['cyber-security', 'security consultant', 'Security Consultant - Partnerships'],
  ['cyber-security', 'cybersecurity', 'Managing Consultant Cybersecurity'],
  ['cyber-security', 'cyber security', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['cyber-security', 'cyber defense', 'Cyber Defense Engineer| St. Louis, MO (100% Onsite or Weekly Travel Required)'],
  ['cyber-security', 'cyber defence', 'Senior Security Engineer, Cyber Defence Operations'],
  ['cyber-security', 'cyber', 'Senior Manager, Cyber Security Advisory – Canada'],
  ['cyber-security', 'infosec', 'InfoSec Engineer'],
  ['cyber-security', 'appsec', 'Application Security Engineer AppSec'],
  ['cyber-security', 'soc analyst', 'L3 SOC Analyst - Brussels'],
  ['cyber-security', 'threat intelligence', 'Senior Threat Intelligence Researcher'],
  ['cyber-security', 'vulnerability', 'Software Vulnerability Analyst'],
  ['cyber-security', 'penetration test', 'Penetration Test Engineer Sr - (R-00135)'],
  ['cyber-security', 'information security', 'Information Security Engineer'],
  ['cyber-security', 'application security', 'Sr. Application Security Engineer'],
  ['cyber-security', 'threat', 'Staff Software Engineer - Identity and Threat Protection'],
  ['cyber-security', 'red team', 'Red Team Tester'],
  ['cyber-security', 'blue team', 'Analista Sênior de Cybersegurança - Blue Team'],
  ];

  it.each(CASES)("chip %s: term %s is in its list and matches %s", (slug, term, title) => {
    const spec = categoryFilterSpec(slug, true);
    expect(spec).not.toBeNull();
    expect(spec!.terms).toContain(term);
    // a stored category value that no row carries, so only the title can answer
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title }, spec!)).toBe(true);
  });

  /**
   * The short terms are the dangerous ones: each title below contains letters a substring match would take, and each
   * is a real row. `operations` must not take DevOps, `product` must not take Production, `ai` must not take Air,
   * `mobile-dev` must not take a place called Mobile, and no security chip may claim a guard.
   */
  const GUARDS: Array<[string, string]> = [
    ["operations", "Lead Platform Engineer (DevOps- Contract)"],
    // #2142, the titles that argued for dropping the bare words: each contains the qualifier and none of them is an
    // operations job. "Talent Operations" and "Sales Operations" are the shapes that made bare "operations" 7,179 of
    // the chip's 8,100 disagreements.
    ["operations", "Staff / Senior Staff Engineer, BOSS Operation Platform"],
    ["operations", "Consultant – Operational Risk Management"],
    ["operations", "M1 - IT Security Lead - Ops"],
    ["legal", "Staff Manager, Global Trade Compliance"],
    // The 238-row follow-up the #2142 body records as "not in this change", measured on the live board on 15 Dec: 366
    // active rows say operation or operational and are reached by no operations occupation. 309 of them are stored as
    // 'other' and the largest families are operational RISK (risk and audit roles), operational resilience and
    // operational governance, which are not operations jobs. The phrases that would recover them are the trap:
    // "operational risk" reaches 49 of the 366 and 48 of its 49 matches sit outside operations, "operations engineer"
    // reaches 675 rows of which 668 are engineering. So the words stay out, and these two rows pin that a future
    // "restore the reach" change has to argue with them rather than around them.
    ["operations", "Operational Risk Officer"],
    ["operations", "Operations Engineer"],
    ["product", "Spacecraft Production Supervisor (2nd Shift)"],
    ["security", "Security Guard"],
    ["cyber-security", "Security Guard"],
    ["mobile-dev", "Field Sales Consultant-Mobile, AL"],
    ["data-analytics", "Data Center Technician"],
    ["ai", "Field Service Representative (Eglin Air Force Base)"],
    ["ai", "Center Operations Manager (Port Said)"],
  ];

  /**
   * The residual #2142 named and did not fix: "Sales Operations Manager" still contains the occupation "operations
   * manager", so a department title can still reach the chip through a phrase. Pinned as a match on purpose - the
   * assertion records today's behaviour and should be flipped to `false` by whatever lands a negative lookbehind for
   * department words, so that change has to face this row.
   */
  it("known over-reach: a department title still reaches operations through 'operations lead'", () => {
    const spec = categoryFilterSpec("operations", true);
    expect(spec).not.toBeNull();
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title: "People & Talent Operations Lead" }, spec!)).toBe(true);
  });

  it.each(GUARDS)("guard: chip %s does not claim %s", (slug, title) => {
    const spec = categoryFilterSpec(slug, true);
    expect(spec).not.toBeNull();
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title }, spec!)).toBe(false);
  });

  /**
   * 14 Dec, owner: the refusal list is right and this title was the fixture's mistake. "Senior Engineer, Motion
   * Planning and Controls, Autonomous Driving" is an engineering role - an autonomous-driving engineer builds the
   * vehicle's software and does not drive, route or move freight. The chip latched onto the word "driving", which is
   * the same substring match that put non-devops jobs under devops. So the title belongs to no logistics chip, and the
   * fixture says so instead of asserting the match.
   */
  const REFUSED_BY_EXCLUSION: Array<[string, string]> = [
    ["logistics", "Senior Engineer, Motion Planning and Controls, Autonomous Driving"],
    ["supply-chain", "Senior Engineer, Motion Planning and Controls, Autonomous Driving"],
    ["warehouse", "Senior Engineer, Motion Planning and Controls, Autonomous Driving"],
    ["transportation", "Senior Engineer, Motion Planning and Controls, Autonomous Driving"],
    ["driving", "Senior Engineer, Motion Planning and Controls, Autonomous Driving"],
  ];

  it.each(REFUSED_BY_EXCLUSION)("refusal: chip %s does not claim %s", (slug, title) => {
    const spec = categoryFilterSpec(slug, true);
    expect(spec).not.toBeNull();
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title }, spec!)).toBe(false);
  });

  /**
   * The other direction: the exclusion must not eat a real logistics role that happens to carry "engineer". If one of
   * these fails, the exclusion has to be narrowed to the title's head noun, not dropped.
   */
  const REAL_ROLES_WITH_ENGINEER: Array<[string, string, string]> = [
    ["logistics", "logistics", "Logistics Engineer"],
    ["logistics", "warehouse", "Warehouse Engineer"],
    ["warehouse", "warehouse", "Warehouse Automation Engineer"],
    ["logistics", "supply chain", "Supply Chain Engineer"],
    ["logistics", "transportation", "Transportation Engineer"],
    ["logistics", "fleet", "Fleet Engineer"],
  ];

  /**
   * Roles that carry no refusal word at all, so they match on their term alone. They are here because the allowlist
   * must not be the only reason a real role survives: if one of these starts failing, the term list moved, not the
   * refusal rule.
   */
  const REAL_ROLES_PLAIN: Array<[string, string, string]> = [
    ["supply-chain", "supply chain", "Supply Chain Analyst"],
    ["transportation", "fleet", "Fleet Operations Manager"],
    ["driving", "driver", "Driver Recruiter"],
  ];

  it.each(REAL_ROLES_PLAIN)("chip %s keeps a plain role: term %s matches %s", (slug, term, title) => {
    const spec = categoryFilterSpec(slug, true);
    expect(spec).not.toBeNull();
    expect(spec!.terms).toContain(term);
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title }, spec!)).toBe(true);
  });

  /**
   * The other direction of the same rule, on the chip that has the refusal list: an engineering role that names a
   * supply-chain word is refused. "Engineer II, Transportation" never reaches the refusal at all - no logistics term
   * matches it - which is the point of testing it here: a title can be out for two different reasons and both should
   * hold.
   */
  const REFUSED_ENGINEER_ROLES: Array<[string, string]> = [
    ["logistics", "Senior Software Engineer, Logistics Platform"],
    ["logistics", "Software Engineer, Warehouse Systems"],
    ["logistics", "Engineer II, Transportation"],
  ];

  it.each(REFUSED_ENGINEER_ROLES)("chip %s refuses the engineering role %s", (slug, title) => {
    const spec = categoryFilterSpec(slug, true);
    expect(spec).not.toBeNull();
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title }, spec!)).toBe(false);
  });

  it.each(REAL_ROLES_WITH_ENGINEER)("chip %s keeps a real role: term %s matches %s", (slug, term, title) => {
    const spec = categoryFilterSpec(slug, true);
    expect(spec).not.toBeNull();
    expect(spec!.terms).toContain(term);
    expect(matchesCategorySpec({ category: "__no_stored_row_has_this__", title }, spec!)).toBe(true);
  });
});
