import { describe, expect, it } from "vitest";
import { fieldsForTitle } from "../recommendations";

/**
 * Owner report 16 Dec: across the two live resumes, 3 of 64 skill strings mapped to any field, and fieldsForTitle
 * returned nothing for React, JavaScript, FastAPI, Git or GitHub. A resume with 28 skills sat in "engineering" only
 * because one of its headings said "DevOps". This is the vocabulary that makes a skill say what it is.
 *
 * Two properties matter as much as the mappings themselves and are asserted here: the bucket-2 tokens (a judgment call
 * each) stay unmapped, and the bucket-3 composite phrases stay unmapped, so the composite-expansion mistake cannot
 * come back through this door.
 */
describe("skill vocabulary: a named technology says which field it belongs to", () => {
  const ENGINEERING = [
    "JavaScript", "TypeScript", "Python", "Java", "Golang", "C#", "Kotlin", "React", "Angular", "Next.js", "Node.js",
    "Express", "Express.js", "FastAPI", "Django", "Flask", "Spring Boot", "Bootstrap", "Tailwind CSS", "HTML", "HTML5",
    "CSS", "CSS3", "REST API", "REST APIs", "API Design", "Microservices", "System Design", "CI/CD", "GitHub Actions",
    "GitLab CI", "Docker", "Kubernetes", "AWS", "Azure", "GCP", "Google Cloud", "Linux", "Git", "GitHub", "GitLab",
    "Playwright", "Cypress", "Unit Testing", "Postman", "OAuth", "SQLite", "ChromaDB",
  ];

  for (const skill of ENGINEERING) {
    it(`${JSON.stringify(skill)} is engineering`, () => {
      expect(fieldsForTitle(skill).has("engineering")).toBe(true);
    });
  }

  it("the AI and design entries land in their own fields", () => {
    expect(fieldsForTitle("Computer Vision").has("data")).toBe(true);
    expect(fieldsForTitle("Figma").has("design")).toBe(true);
  });

  it("a title that merely contains a short token is not dragged in", () => {
    // "go" is deliberately absent: the boundary would let "Go To Market Manager" read as engineering.
    expect(fieldsForTitle("Go To Market Manager").has("engineering")).toBe(false);
    expect(fieldsForTitle("Logo Designer").has("engineering")).toBe(false);
    // "git" must not fire inside "github", and "java" must not fire inside "javascript".
    expect(fieldsForTitle("GitHub").has("engineering")).toBe(true);
    expect(fieldsForTitle("Javanese Translator").has("engineering")).toBe(false);
  });
});

describe("skill vocabulary: the judgment calls stay unmapped", () => {
  const JUDGMENT = [
    "SQL", "PostgreSQL", "MySQL", "DynamoDB", "Kafka", "Spark", "Snowflake", "Power BI", "ETL", "Data Modeling",
    "Data Visualization", "LLM", "UI Design", "Design Systems", "Prototyping", "Responsive Design", "Security",
    "Agile", "Jira", "Onboarding", "Salesforce", "Forecasting", "API Orchestration",
  ];

  for (const skill of JUDGMENT) {
    it(`${JSON.stringify(skill)} maps to no field`, () => {
      expect([...fieldsForTitle(skill)]).toEqual([]);
    });
  }

  it("a composite phrase is not a field, however engineering it sounds", () => {
    for (const phrase of [
      "scheduled task systems (APScheduler)",
      "canvas - based scrubbers",
      "WebP asset pipelines",
      "Netlify deployment",
    ]) {
      expect([...fieldsForTitle(phrase)]).toEqual([]);
    }
  });

  it("two judgment items were already mapped by title keywords, which is why a label was load-bearing", () => {
    // Not added here: "full-stack" and "devops" are long-standing engineering title keywords, so these two strings
    // already mapped. That is the whole reason oliveridleymediaa's resume read as engineering - the words sat inside a
    // label. They stay as they are; removing them would be a different change with a different blast radius.
    expect(fieldsForTitle("Full-Stack Architecture").has("engineering")).toBe(true);
    expect(fieldsForTitle("Tooling & DevOps: Git/GitHub").has("engineering")).toBe(true);
  });
});
