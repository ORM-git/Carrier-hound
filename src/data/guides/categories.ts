// TODO: REPLACE WITH REAL CONTENT
export interface CategoryLandingData {
  slug: string;
  name: string;
  eyebrow: string;
  title: string;
  lede: string;
  proofStrip: {
    heading: string;
    subheading: string;
    metrics: {
      label: string;
      value: string;
    }[];
  };
  openingsCount: string;
  openingsDescription: string;
  titleAliases: string[];
  faqs: {
    question: string;
    answer: string;
  }[];
  relatedGuides: {
    title: string;
    description: string;
    href: string;
  }[];
}

export const CATEGORY_LANDINGS: Record<string, CategoryLandingData> = {
  devops: {
    slug: "devops",
    name: "DevOps & Cloud Infrastructure",
    eyebrow: "FRESH INFRASTRUCTURE ROLES",
    title: "Unindexed DevOps & Cloud Platform Engineering Positions",
    lede: "Discover direct engineering requisitions before they are syndicated to public job aggregators. Filter remote infrastructure roles by salary band and tech stack.",
    proofStrip: {
      heading: "Links To The Employer's Own Posting",
      subheading: "Openings link to the employer's own posting.",
      metrics: [
        { label: "Where it is posted", value: "Employer's own site" },
        { label: "Direct Company Listings", value: "100%" },
      ],
    },
    openingsCount: "Infrastructure Roles Linked To The Employer",
    openingsDescription: "The listings below link to the employer's own posting, so you can read the role where it was posted.",
    titleAliases: [
      "Site Reliability Engineer (SRE)",
      "Platform Engineer",
      "Cloud Infrastructure Architect",
      "DevSecOps Engineer",
      "Kubernetes Systems Specialist",
      "GitOps Release Engineer",
      "AWS Cloud Engineer",
      "GCP Platform Specialist",
      "Observability Engineer",
      "Terraform Automation Lead",
      "Core Systems Architect",
    ],
    faqs: [
      {
        question: "How do I apply directly to the employer?",
        answer: "Each listing opens the employer's own application page on their careers site, where you apply directly. There is no intermediary form and no aggregator in between.",
      },
      {
        question: "Are these infrastructure roles open to international applicants?",
        answer: "Each listing explicitly indicates residency requirements. Use the country filter in the full job search to isolate worldwide, EU-only, or US-only positions.",
      },
      {
        question: "How quickly are filled roles removed from the feed?",
        answer: "Closed listings are removed from active results.",
      },
    ],
    relatedGuides: [
      {
        title: "DevOps Title Ladder & Seniority Benchmark",
        description: "Explore compensation bands from Junior to Staff Platform Architect.",
        href: "/remote/devops-engineer/titles",
      },
      {
        title: "The Zero-Ghost Protocol for Technical Roles",
        description: "How to confirm active budget on technical engineering openings.",
        href: "/remote/remote-job-search-secrets",
      },
    ],
  },
  design: {
    slug: "design",
    name: "Product & UI/UX Design",
    eyebrow: "CURATED DESIGN REQUISITIONS",
    title: "Remote Product Design & Design Systems Opportunities",
    lede: "Skip crowded portfolio queues on public boards. Access unindexed Product Designer, Design Technologist, and UX Research openings directly from hiring teams.",
    proofStrip: {
      heading: "Direct Design Studio Listings",
      subheading: "Vetted digital product studios and high-growth venture design teams.",
      metrics: [
        { label: "Where it is posted", value: "Employer's own site" },
        { label: "Direct Studio Source", value: "100%" },
      ],
    },
    openingsCount: "Product Design Roles Linked To The Employer",
    openingsDescription: "Direct feeds from design-led companies seeking senior individual contributors and systems architects.",
    titleAliases: [
      "Senior Product Designer",
      "Staff UI/UX Designer",
      "Design Systems Lead",
      "UX Research Specialist",
      "Design Technologist",
      "Interaction Designer",
      "Visual Brand Designer",
      "Head of Product Design",
      "Mobile Product Designer",
    ],
    faqs: [
      {
        question: "Do these design openings include portfolio requirements?",
        answer: "Yes, all design postings navigate to the official application form where you can link your portfolio, case study repository, or Figma prototypes.",
      },
      {
        question: "Can I filter by specific design tools like Figma or Design Systems?",
        answer: "Yes, our exact title and keyword search engine supports querying for design systems, Figma tokens, mobile iOS/Android, and web applications.",
      },
    ],
    relatedGuides: [
      {
        title: "Product Design Title Ladders & Compensation",
        description: "Seniority benchmarks, equity expectations, and remote design salaries.",
        href: "/remote/product-designer/titles",
      },
      {
        title: "How to Build Portfolios That Skip HR Recruiter Screens",
        description: "Presenting systems architecture and measurable product outcomes.",
        href: "/remote/hidden-job-market-guide",
      },
    ],
  },
  marketing: {
    slug: "marketing",
    name: "Growth & Product Marketing",
    eyebrow: "REVENUE & GROWTH POSTINGS",
    title: "High-Leverage Growth & Product Marketing Requisitions",
    lede: "Connect directly with SaaS founders and CMOs hiring for Growth Engineering, Product Marketing, Lifecycle Management, and Demand Generation without agency friction.",
    proofStrip: {
      heading: "Validated Growth Opportunities",
      subheading: "Strictly filtered for venture-backed and profitable software businesses.",
      metrics: [
        { label: "Where it is posted", value: "Employer's own site" },
        { label: "Salary Data", value: "When Listed" },
      ],
    },
    openingsCount: "Marketing Roles Linked To The Employer",
    openingsDescription: "Direct requisitions from companies actively scaling their acquisition, retention, and content engines.",
    titleAliases: [
      "Product Marketing Manager (PMM)",
      "Head of Growth",
      "Director of Demand Generation",
      "Lifecycle Marketing Lead",
      "Content & Brand Strategist",
      "Growth Marketing Specialist",
      "Technical SEO Director",
      "VP of Marketing",
    ],
    faqs: [
      {
        question: "Are these marketing roles performance/commission-only or salaried?",
        answer: "We strictly filter out commission-only and multi-level marketing roles. 100% of listings on CareerMonke are legitimate W2/EOR salaried or fixed-rate contract positions.",
      },
    ],
    relatedGuides: [
      {
        title: "The Unadvertised Pipeline for Growth Roles",
        description: "How early stage companies hire growth leaders before announcing public rounds.",
        href: "/remote/hidden-job-market-guide",
      },
    ],
  },
  data: {
    slug: "data",
    name: "Data Platform & Analytics",
    eyebrow: "DATA & ANALYTICS PIPELINES",
    title: "Unindexed Data Engineering & Analytics Roles",
    lede: "Direct company requisitions for Snowflake, dbt, Databricks, Apache Spark, and modern analytics platform architects at premier distributed organizations.",
    proofStrip: {
      heading: "Clean Data Pipeline Sources",
      subheading: "Data-intensive tech enterprises, linked to the employer's own posting.",
      metrics: [
        { label: "Where it is posted", value: "Employer's own site" },
        { label: "Modern Data Stack", value: "94%" },
        { label: "Direct Company Listings", value: "100%" },
      ],
    },
    openingsCount: "Data Roles Linked To The Employer",
    openingsDescription: "Targeted data architecture, machine learning engineering, and business intelligence opportunities.",
    titleAliases: [
      "Senior Data Engineer",
      "Analytics Engineer (dbt)",
      "Staff Data Architect",
      "BI Solutions Engineer",
      "Machine Learning Data Specialist",
      "Data Platform Lead",
      "Data Governance Engineer",
    ],
    faqs: [
      {
        question: "Do these roles focus on modern data stack tooling?",
        answer: "Yes, our indexing taxonomy highlights roles utilizing modern cloud data warehouses (Snowflake, BigQuery, Databricks) and transformation frameworks (dbt, Dagster, Airflow).",
      },
    ],
    relatedGuides: [
      {
        title: "Engineering Compensation Bands in 2026",
        description: "Salary benchmarks across data, ML, and software engineering disciplines.",
        href: "/remote/devops-engineer/titles",
      },
    ],
  },
  support: {
    slug: "support",
    name: "Customer Support & Success",
    eyebrow: "CUSTOMER ADVOCACY OPENINGS",
    title: "Remote Customer Support & Success Requisitions",
    lede: "Escape low-wage call center postings. Find legitimate Tier 2/3 technical support, Customer Success Management, and client onboarding roles at leading software firms.",
    proofStrip: {
      heading: "Direct From The Employer",
      subheading: "Filtering out spam agencies and commission-only disguised positions.",
      metrics: [
        { label: "Where it is posted", value: "Employer's own site" },
        { label: "Software / Tech Ratio", value: "96%" },
        { label: "Direct Employer URL", value: "100%" },
      ],
    },
    openingsCount: "Support Roles Linked To The Employer",
    openingsDescription: "Empathetic, technical, and high-touch support roles at organizations that value their customer success teams.",
    titleAliases: [
      "Customer Success Manager (CSM)",
      "Technical Support Specialist (Tier 2/3)",
      "Customer Onboarding Manager",
      "Support Operations Specialist",
      "Enterprise Account Manager",
      "Client Solutions Engineer",
    ],
    faqs: [
      {
        question: "Do these support positions require specific timezone coverage?",
        answer: "Most support teams specify required shift hours or regional timezones (e.g., US Eastern, Central European Time). These are clearly labeled on each listing card.",
      },
    ],
    relatedGuides: [
      {
        title: "Asynchronous Work Playbook",
        description: "How to evaluate company culture and communication standards before signing.",
        href: "/remote/remote-job-search-secrets",
      },
    ],
  },
};
