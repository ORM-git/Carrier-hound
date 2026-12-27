import { describe, expect, it } from "vitest";
import { EMPTY_RESUME_PROFILE, mergeAiProfile, normalizeSkillItems } from "../resumeProfile";

/**
 * Two things the bracket fix does that its content test cannot see.
 *
 * 1. THE COUNT. A normaliser that drops an item instead of merging it passes a "no fragments left" assertion: the
 *    fragments are gone, they just took a real skill with them. The six arrays below are the ones the repair SQL
 *    targets, copied from the stored rows on 21 Dec (damaged item count 183). The repair's dry run produced
 *    37 / 39 / 22 / 18 / 40 / 20 items, a total of 176, and the whole table went 777 -> 770 skill items. A merge can
 *    only reduce the count by the number of items it folds in, so these numbers are the arithmetic, not a snapshot:
 *    -3 for the four-into-one, -1 for each of the four two-into-one merges, and 0 for the orphan tail.
 *
 * 2. THE ROUTE. The labels in those arrays ("Languages: Java", "Programming Languages: Python", "Core Concepts:
 *    Data Structures") are not cleaner output - cleanSkillItem has always stripped them. They are what the AI-merge
 *    path stored, because finalize() used cleanField and never the cleaner. Once normalizeSkillItems runs inside
 *    finalize(), that route is cleaned too. Without a cell here, the next change to the merge path can reintroduce
 *    the bypass and nothing notices, because the parse path's own tests stay green.
 */
const isFragment = (s: string): boolean =>
  (s.match(/[([{]/g) || []).length !== (s.match(/[)\]}]/g) || []).length;

describe("the six stored skill arrays the repair targets", () => {
  const cases = [
  {
    // de8f099d-8a26-4793-85b2-393ce788b466 - Cloud/DevOps: AWS (SQS, EC2, S3, Lambda)
    damaged: ["Languages: Java", "JavaScript", "TypeScript", "Python", "SQL", "Frameworks: Spring Boot", "Hibernate/JPA", "React.js", "Next.js", "Node.js", "NestJS", "Frontend: React.js", "Component-Based Development", "State Management", "Responsive UI", "API Integration", "Backend: REST APIs", "JSON", "Microservices", "OOP", "Design Patterns", "Swagger/OpenAPI", "Databases: MySQL", "Redis", "Query Optimization", "Cloud/DevOps: AWS (SQS", "EC2", "S3", "Lambda)", "Docker", "Jenkins", "Maven", "Git", "CI/CD", "Practices: Agile/Scrum", "SDLC", "JUnit", "Code Reviews", "Debugging", "Performance Tuning"],
    expected: 37,
  },
  {
    // 24e85138-f97c-46fc-9a98-00d321537795 - GCP (Dataflow, Vertex AI) + Rekognition
    damaged: ["Languages & Backend: Python", "SQL", "JavaScript", "FastAPI", "Flask", "Kafka", "Docker", "Git", "TensorFlow", "Scikit-learn", "XGBoost", "Hugging Face Transformers", "Sentence Transformers", "YOLO", "Gemini", "Groq", "OpenRouter", "LangChain", "LangGraph", "Agno", "LLM Engineering: RAG", "Context Engineering", "Tool Calling", "MCP", "Pydantic Outputs", "LLM-as-Judge", "Databases & Storage: MySQL", "MongoDB", "Redis", "Elasticsearch", "BigQuery", "Neo4j", "FAISS", "Textract", "Translate", "Rekognition)", "GCP (Dataflow", "Vertex AI)", "Python", "MySQL"],
    expected: 39,
  },
  {
    // b9284ff8-387c-4e21-b482-55775a3c7c2c - Python (Tkinter, Flask)
    damaged: ["Programming", "Python (Tkinter", "Flask)", "Java", "JavaScript", "TypeScript", "SQL", "C", "AI / ML", "Google Gemini Multimodal API", "Prompt Engineering", "JSON Schema Validation", "AWS ML", "Python", "HTML", "CSS", "React", "Flask", "AWS", "Data Analysis", "Machine Learning", "Git", "Security"],
    expected: 22,
  },
  {
    // 9e188a73-378b-4afb-897c-5e35afd6c0ac - Sensor Integration (DHT11, Ultrasonic)
    damaged: ["Programming Languages: Python", "Java", "Edge AI", "NVIDIA Jetson (Jetson Nano)", "Core Concepts: Data Structures", "Cloud Fundamentals (Microsoft Azure)", "Arduino UNO", "Sensor Integration (DHT11", "Ultrasonic)", "Wireless Communication", "NVIDIA Jetson Nano", "Embedded Firmware Prototyping", "Data Analytics", "Python", "Azure", "Machine Learning", "PyTorch", "Prototyping", "Security"],
    expected: 18,
  },
  {
    // 875f374b-fba7-4ca6-85a7-0f615b192a60 - VNet)
    damaged: ["Languag es: Python", "SQL", "Scikit - learn", "EfficientNet", "Transfer Learning", "SHAP", "K - Means", "Regression", "Classification", "Computer Vision", "Natural", "Language Processing (NLP)", "Agentic AI", "AI Agents", "Generative AI", "ChatGPT", "Claude", "Data Analysis: Pandas", "NumPy", "EDA", "Feature Engineering", "Statistical Analysis", "A/B Testing", "Visualization & BI: Matplotlib", "Seaborn", "Power BI", "Tableau", "Excel", "MLOps & Deployment: Docker", "FastAPI", "Streamli t", "Hugging Face Spaces", "Git", "GitHub", "GitHub Actions", "VNet)", "REST APIs", "Twilio", "Jupyter", "Core CS: Data Structures"],
    expected: 40,
  },
  {
    // 5371092c-1ecf-441b-863e-5e286611d302 - AWS (ECS, S3, Lambda)
    damaged: ["TypeScript", "JavaScript", "React", "Next.js", "Node.js", "Express", "PostgreSQL", "SQL", "Redis", "Docker", "AWS (ECS, S3", "Lambda)", "Git", "GitHub Actions", "Playwright", "Jest", "REST APIs", "data modelling", "Redux", "AWS", "GitHub"],
    expected: 20,
  },
  ];

  it("merges to the repair's counts, not to fewer", () => {
    const lengths = cases.map((c) => normalizeSkillItems(c.damaged).length);
    expect(lengths).toEqual(cases.map((c) => c.expected));
    // 183 damaged items -> 176; the table-level read is 777 -> 770.
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(176);
  });

  it("leaves no unbalanced bracket behind in any of the six", () => {
    for (const c of cases) expect(normalizeSkillItems(c.damaged).filter(isFragment)).toEqual([]);
  });

  it("does not drop a neighbouring skill to make a merge fit", () => {
    // A count-only check on the pair would pass a merge that swallowed "Redis"; this one cannot.
    expect(normalizeSkillItems(["Docker", "AWS (ECS, S3", "Lambda)", "Redis"])).toEqual([
      "Docker",
      "AWS (ECS, S3, Lambda)",
      "Redis",
    ]);
    expect(normalizeSkillItems(["GCP (Dataflow", "Vertex AI)", "Rekognition)", "BigQuery"])).toEqual([
      "GCP (Dataflow, Vertex AI, Rekognition)",
      "BigQuery",
    ]);
  });
});

describe("a skill that arrives through the AI merge", () => {
  it("comes out cleaned, label-free and merged, like every other route", () => {
    const merged = mergeAiProfile(
      { skills: ["Languages: Java", "AWS (ECS, S3", "Lambda)"] } as never,
      { ...EMPTY_RESUME_PROFILE, skills: ["Docker"] }
    );
    expect(merged.skills).toContain("Java");
    expect(merged.skills).toContain("AWS (ECS, S3, Lambda)");
    expect(merged.skills).toContain("Docker");
    expect(merged.skills).not.toContain("Languages: Java");
    expect(merged.skills.filter(isFragment)).toEqual([]);
  });
});
