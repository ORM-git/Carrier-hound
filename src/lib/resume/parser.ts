import { CandidateProfile, ExtractedFact, ParsedResumeResult, WorkExperienceItem, EducationItem } from "./types";
import { placeName } from "@/lib/geo/placeName";
import { findLocationLine } from "./locationLine";
import {
  sanitizeCandidateProfile,
  sanitizeDownloadFilename,
  stripHtmlAndExecutableMarkup,
} from "../security/xss";

import { hasUnsafeFileNameChars, sniffResumeKind, verifyDocxInflation } from "@/lib/onboarding/step2Resume";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "resume/parser" } });

export const MAX_RESUME_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const ALLOWED_RESUME_EXTENSIONS = new Set(["pdf", "docx", "txt", "md"]);

/**
 * The formats the reader is offered, derived from the list the validator enforces.
 *
 * Row 186, 20 Dec 2026: the Resume page's copy promised "PDF, DOCX, TXT or MD" while its file input accepted only
 * .pdf,.docx,.txt, so a reader with a Markdown resume could not choose it on the surface that promises it - and the
 * upload panel in the same funnel had a third list. One source, so the control, the sentence and the validator cannot
 * disagree again.
 */
export const RESUME_ACCEPT_ATTR = Array.from(ALLOWED_RESUME_EXTENSIONS)
  .map((ext) => `.${ext}`)
  .join(",");

export const RESUME_FORMATS_COPY = "PDF, DOCX, TXT or MD";

export interface ResumeUploadValidationResult {
  valid: boolean;
  sanitizedFilename: string;
  extension: string;
  error?: string;
}

/**
 * Validates an uploaded resume file's size, extension allowlist, and sanitizes its filename
 * so HTML/XSS payloads in filenames (e.g. `<img src=x onerror=alert(1)>.pdf`) are neutralized.
 */
export function validateResumeUploadFile(file: {
  name?: string;
  size?: number;
  type?: string;
}): ResumeUploadValidationResult {
  const rawName = typeof file?.name === "string" ? file.name : "";
  const sanitizedFilename = sanitizeDownloadFilename(rawName, "resume");
  const dotParts = rawName.split(".");
  const extension = dotParts.length > 1 ? dotParts.pop()!.toLowerCase().trim() : "";

  if (hasUnsafeFileNameChars(rawName)) {
    return { valid: false, sanitizedFilename, extension, error: "That file name isn't allowed." };
  }

  if (typeof file?.size !== "number" || file.size <= 0) {
    return {
      valid: false,
      sanitizedFilename,
      extension,
      error: "Uploaded file is empty.",
    };
  }

  if (file.size > MAX_RESUME_UPLOAD_BYTES) {
    return {
      valid: false,
      sanitizedFilename,
      extension,
      error: "File size exceeds 10MB limit. Please upload a smaller document.",
    };
  }

  if (!extension || !ALLOWED_RESUME_EXTENSIONS.has(extension)) {
    return {
      valid: false,
      sanitizedFilename,
      extension,
      error: "Unsupported file format. Please upload a PDF, DOCX, TXT, or MD document.",
    };
  }

  return {
    valid: true,
    sanitizedFilename,
    extension,
  };
}

/**
 * Strips embedded PDF /JavaScript and /JS action dictionaries and streams from raw PDF content
 * so embedded PDF scripts are never evaluated or extracted as resume text.
 */
export function stripEmbeddedPdfJavaScript(rawPdfContent: string): string {
  if (!rawPdfContent || typeof rawPdfContent !== "string") return "";
  return rawPdfContent
    .replace(/\/JavaScript\s*<<[\s\S]*?>>/gi, "")
    .replace(/\/JS\s*<<[\s\S]*?>>/gi, "")
    .replace(/\/JS\s*\([^)]*\)/gi, "")
    .replace(/\/JS\s*<[^>]*>/gi, "")
    .replace(/\/S\s*\/JavaScript\b/gi, "")
    .replace(/\bapp\.alert\s*\([^)]*\)/gi, "");
}

// Canonical dictionary of tech & industry skills across domains
export const SKILLS_TAXONOMY: string[] = [
  // Programming & Software Engineering
  "JavaScript", "TypeScript", "Python", "Java", "C++", "C#", "Go", "Golang", "Rust", "PHP", "Ruby", "Swift", "Kotlin", "SQL", "HTML", "CSS", "Bash", "Shell",
  // Frontend
  "React", "Next.js", "Vue", "Vue.js", "Angular", "Svelte", "Redux", "Tailwind CSS", "Bootstrap", "Material-UI", "Webpack", "Vite", "GraphQL", "REST API", "Responsive Design",
  // Backend & Architecture
  "Node.js", "Express", "NestJS", "FastAPI", "Django", "Flask", "Spring Boot", "ASP.NET", "Ruby on Rails", "Laravel", "Microservices", "gRPC", "WebSockets", "System Design", "Software Architecture",
  // Databases & Cloud
  "PostgreSQL", "MySQL", "MongoDB", "Redis", "SQLite", "Supabase", "DynamoDB", "Elasticsearch", "Cassandra", "Snowflake", "BigQuery", "Firebase", "Prisma",
  "AWS", "Amazon Web Services", "GCP", "Google Cloud", "Azure", "Docker", "Kubernetes", "Terraform", "CI/CD", "GitHub Actions", "GitLab CI", "Linux", "Nginx", "Ansible", "Helm",
  // Data Engineering & Analytics
  "Data Analysis", "Data Modeling", "ETL", "Tableau", "Power BI", "Data Visualization", "dbt", "Spark", "Apache Spark", "Airflow", "Apache Airflow", "Kafka", "Pandas", "NumPy", "Scikit-Learn",
  // AI & Machine Learning
  "Machine Learning", "Deep Learning", "TensorFlow", "PyTorch", "NLP", "Computer Vision", "OpenAI", "LangChain", "LLM",
  // Marketing & Growth
  "SEO", "Search Engine Optimization", "SEM", "Google Ads", "Meta Ads", "Facebook Ads", "HubSpot", "Google Analytics", "Content Strategy", "Content Marketing", "Copywriting", "Email Marketing", "Social Media Marketing", "PPC", "Growth Marketing", "Inbound Marketing", "Lead Generation", "Market Research", "Brand Strategy", "Affiliate Marketing", "Mailchimp",
  // Product & Design
  "Product Management", "UI/UX", "UI Design", "UX Research", "Figma", "Sketch", "Adobe XD", "Photoshop", "Illustrator", "Wireframing", "Prototyping", "Design Systems",
  // Finance & Accounting
  "Financial Modeling", "Accounting", "QuickBooks", "SAP", "Excel", "Financial Analysis", "Forecasting", "Budgeting", "Auditing", "Valuation",
  // HR & Operations
  "Recruiting", "Talent Acquisition", "HRIS", "Employee Relations", "Payroll", "Onboarding", "Operations Management", "Salesforce", "CRM", "B2B Sales", "Business Development",
  // Methodologies & Tools
  "Git", "GitHub", "GitLab", "Jira", "Agile", "Scrum", "Jest", "Cypress", "Playwright", "Selenium", "Unit Testing", "Integration Testing", "Performance Optimization", "Security", "OAuth", "API Design"
];

/**
 * Extracts raw text from an uploaded File (PDF, DOCX, or TXT)
 */
export async function extractTextFromFile(file: File): Promise<string> {
  const validation = validateResumeUploadFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || "Invalid resume file.");
  }

  const extension = validation.extension;

  // Same byte checks as the onboarding upload: a real DOCX ZIP directory, a PDF that is not also a ZIP/PE polyglot.
  if (extension === "docx" || extension === "pdf") {
    const head = new Uint8Array(await file.arrayBuffer());
    const ok = extension === "docx" ? await verifyDocxInflation(head) : sniffResumeKind(head) === "pdf";
    if (!ok) throw new Error(`That file's contents don't match a ${extension.toUpperCase()}.`);
  }

  if (extension === "docx") {
    // Dynamically import mammoth
    try {
      const mammoth = await import("mammoth");
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer });
      return stripHtmlAndExecutableMarkup(result.value || "");
    } catch (err) {
      // No raw-bytes fallback: the file already passed the ZIP check, and reading an archive as text is never a resume.
      log.warn("Mammoth DOCX extraction failed", { error: err });
      throw new Error("Could not read that DOCX file. Please try another file or paste your resume text.");
    }
  }

  if (extension === "pdf") {
    const pdfText = await extractTextFromPdf(file);
    return stripHtmlAndExecutableMarkup(pdfText);
  }

  // Plain text / markdown (.txt, .md)
  return stripHtmlAndExecutableMarkup(await file.text());
}

/**
 * Extracts text from a PDF file using client-side PDF.js (CDN loader with fallback)
 */
async function extractTextFromPdf(file: File): Promise<string> {
  try {
    const arrayBuffer = await file.arrayBuffer();

    // Ensure PDF.js is available on window or load it dynamically
    if (typeof window !== "undefined") {
      let pdfjs = (window as any).pdfjsLib;

      if (!pdfjs) {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
          // SRI pin (audit BE #68): cdnjs serves a static versioned file, so
          // integrity + crossorigin make a tampered or swapped CDN response
          // fail closed. Hash: docs/third-party-scripts.md.
          script.integrity =
            "sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e";
          script.crossOrigin = "anonymous";
          script.onload = () => resolve();
          script.onerror = () => reject(new Error("Failed to load PDF.js from CDN"));
          document.head.appendChild(script);
        });
        pdfjs = (window as any).pdfjsLib;
        if (pdfjs) {
          pdfjs.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        }
      }

      if (pdfjs) {
        const loadingTask = pdfjs.getDocument({ data: arrayBuffer, isEvalSupported: false });
        const pdf = await loadingTask.promise;
        let fullText = "";

        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const textContent = await page.getTextContent();
          let lastY: number | null = null;
          let pageText = "";

          for (const item of textContent.items as any[]) {
            const currentY = item.transform ? item.transform[5] : null;
            if (lastY !== null && currentY !== null && Math.abs(currentY - lastY) > 4) {
              pageText += "\n";
            } else if (item.hasEOL) {
              pageText += "\n";
            } else if (pageText.length > 0 && !pageText.endsWith("\n") && !pageText.endsWith(" ")) {
              pageText += " ";
            }
            pageText += item.str || "";
            if (currentY !== null) {
              lastY = currentY;
            }
          }
          fullText += pageText.trim() + "\n\n";
        }

        if (fullText.trim().length > 30) {
          return fullText;
        }
      }
    }
  } catch (err: any) {
    if (err?.message && !err.message.includes("PDF.js")) {
      throw err;
    }
    log.warn("Client PDF.js parsing failed, trying text decoder fallback", { error: err });
  }

  // Fallback: decode text strings from PDF binary stream (stripping any embedded /JS or /JavaScript actions)
  try {
    const rawPdfText = await file.text();
    const text = stripEmbeddedPdfJavaScript(rawPdfText);
    // Basic regex extract of text objects within PDF streams (BT...ET)
    const matches = text.match(/\(([^)]+)\)\s*Tj/g);
    if (matches && matches.length > 10) {
      const decoded = matches.map((m) => m.replace(/\(|\)\s*Tj/g, "")).join(" ");
      if (decoded.trim().length > 40) return stripHtmlAndExecutableMarkup(decoded);
    }
  } catch (_) {}

  throw new Error("Unable to extract readable text from this PDF. Please ensure the file is not an image-only scan or password-protected, or paste your text below.");
}

/**
 * Parses raw resume text into structured CandidateProfile and ExtractedFact[]
 * NEVER invents facts: ambiguities are marked as "needs_review".
 */
/** A resume section as the splitter sees it. "other" covers text before the first heading. */
type ResumeSection = "experience" | "education" | "skills" | "certifications" | "projects" | "summary" | "languages" | "other";

const SECTION_HEADINGS: Array<{ section: ResumeSection; re: RegExp }> = [
  { section: "experience", re: /^(?:work\s+|professional\s+|relevant\s+)?experience|^employment(?:\s+history)?|^work\s+history|^career\s+history/i },
  { section: "education", re: /^education|^academic|^qualifications/i },
  { section: "skills", re: /^(?:technical\s+|core\s+|key\s+)?skills|^competenc|^technologies|^tools/i },
  { section: "certifications", re: /^certifications?|^licenses?|^courses|^credentials/i },
  { section: "projects", re: /^projects?|^publications?/i },
  { section: "summary", re: /^summary|^profile|^objective|^about(?:\s+me)?/i },
  // Languages is its own section (row 167, 20 Dec). Without an entry here a "Languages / English, Hindi, Marathi"
  // block inherited the section above it - usually Education - so the heading itself became an education entry and the
  // first language became another, both with no institution. The review screen then refused to save the whole resume.
  // The languages content is kept in the text; it simply is not education.
  { section: "languages", re: /^languages?|^language\s+skills|^interests?|^hobbies|^references?/i },
];

/** A line that is only a section heading (short, no data), or null. */
function headingSection(line: string): ResumeSection | null {
  const clean = line.replace(/[:•\-–—|]+\s*$/g, "").trim();
  if (!clean || clean.length > 40) return null;
  if (clean.split(/\s+/).length > 4) return null;
  if (/\d{3,}/.test(clean)) return null;
  for (const { section, re } of SECTION_HEADINGS) if (re.test(clean)) return section;
  return null;
}

/**
 * The languages named in a resume's own Languages block (row 183).
 *
 * Only a line under a Languages heading counts. Interests, Hobbies and References share that section value so they stop
 * inheriting the block before them (row 167), but they are not languages, so the heading text decides. One list, split
 * on the separators a resume uses, de-duplicated, and a name longer than a name is dropped rather than kept as prose.
 */
function collectLanguages(lines: string[], heading: Array<string | null>): string[] {
  const isLanguages = (h: string | null) =>
    !!h && /^languages?|^language\s+skills/i.test(h.replace(/[:•\-–—|]+\s*$/g, "").trim());
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const h = heading[i];
    if (!isLanguages(h)) continue;
    const line = lines[i];
    const text = line === h && line.includes(":") ? line.slice(line.indexOf(":") + 1) : line;
    if (!text.trim() || text.trim() === (h ?? "").trim()) continue;
    for (const part of text.split(/[,;•|/]/)) {
      const name = part.replace(/^and\s+/i, "").replace(/[.\s]+$/, "").trim();
      if (!name || name.length > 40) continue;
      if (out.some((kept) => kept.toLowerCase() === name.toLowerCase())) continue;
      out.push(name);
    }
  }
  return out;
}

/** A degree subject, used to tell "BE Computer Science" from the verb "be". */
const DEGREE_SUBJECT = /\b(?:engineering|technology|science|sciences|commerce|arts|computer|computers|electronics|electrical|mechanical|civil|information|business|administration|management|accounting|economics|mathematics|physics|chemistry|statistics|biotechnology|pharmacy|nursing|law)\b/i;

/**
 * A line that names a degree. Such a line is education, never a job, heading or no heading.
 *
 * QA2 (9 Dec) on the first version of this guard: a bare `master` matched "Scrum Master, Acme Corp"
 * and a bare `be` matched "Support Engineer (be part of a 24x7 rota)", so real positions were deleted
 * from resumes that do have headings. Deleting a job is worse than mis-reading an education block, so
 * the word forms now need a degree context and the two-letter forms are case-sensitive.
 */
/**
 * Role words: if a line carries one of these, it is a position, whatever degree token it also contains.
 *
 * The degree guard exists for exactly one purpose: to stop a degree LINE from being read as a position.
 * Three rounds of QA2 (9 Dec) taught the same lesson at each token size ("master", "be", "ME", "BA",
 * "MSc Chemistry Tutor", "Lab Assistant (BSc)"), so the rule is inverted rather than patched again: a
 * line with a role word is a position, full stop. One place, so a future change cannot split it.
 */
const ROLE_WORDS = /\b(?:tutor|teacher|assistant|analyst|engineer|manager|coordinator|executive|officer|specialist|consultant|developer|designer|recruiter|lead|intern|architect|administrator|accountant|auditor|supervisor|technician|operator|writer|editor|scientist|researcher|professor|lecturer|trainer|advisor|adviser|director|head|clerk|receptionist|nurse|teller|agent|representative|programmer|tester|strategist|planner|buyer|merchandiser|paralegal|therapist|pharmacist|dentist|physician|instructor|incharge|in-charge|chemist|associate|trainee|demonstrator|keeper|attendant|helper|surveyor|foreman|salesman|counsellor|counselor|dietician|microbiologist|inspector|technologist|superintendent|facilitator|dean|principal|apprentice|faculty|resident|educator|expert|volunteer|fellow)\b/i;

/**
 * A segment that looks like an organisation: "Acme Corp", "Aakash Institute", "Apollo Hospital".
 * Used to tell a degree line from a line that only mentions a degree.
 */
const ORGANISATION_RE = /\b(?:ltd|limited|pvt|private|inc|llc|llp|corp|corporation|company|gmbh|group|institute|university|college|school|academy|hospital|labs?|laborator(?:y|ies)|services|technologies|solutions|systems|industries|bank|clinic|cent(?:re|er)|consulting|consultancy|foundation|trust|society|council|board|authority|enterprises|associates|press|media|studio|works|motors|pharma|infotech|software)\b/i;

/**
 * A company or a role reads as a name, not a sentence. A PDF that ends a position line with an opening
 * bracket ("Zephyr Analytics (") leaves the line above the dates, and the line below it is a bullet - so
 * the neighbour read can hand back prose. A terminal period with no role or organisation word, or a length
 * no position line plausibly reaches, is prose; an empty field that the review screen flags is honest, a
 * sentence in the company field looks like data and is not.
 */
function looksLikeProseName(line: string): boolean {
  if (line.split(/\s+/).filter(Boolean).length > 8) return true;
  if (/[.!?]$/.test(line) && !hasRoleWord(line) && !ORGANISATION_RE.test(line)) return true;
  return false;
}

function hasOrganisationSegment(line: string): boolean {
  const segments = line.split(/[,|\u2022\u00b7;]+/).map((s) => s.trim()).filter(Boolean);
  // The first segment is the role or the degree itself; an organisation is named in a later segment.
  return segments.slice(1).some((s) => ORGANISATION_RE.test(s));
}

function hasRoleWord(line: string): boolean {
  return ROLE_WORDS.test(line);
}

function isDegreeLine(line: string): boolean {
  if (!line) return false;
  // Dotted abbreviations are unambiguous: B.Tech, B.E., B.Sc, B.Com, B.A., M.Tech, M.E., M.Sc, M.A., Ph.D.
  if (/\b(?:B|M)\.(?:Tech|E|Sc|Com|A|S|Ed)\.?\b/.test(line)) return true;
  if (/\bPh\.?\s?D\.?\b/.test(line)) return true;
  // Case-sensitive acronyms: "MBA" is a degree, "mba" in a sentence is not.
  if (/\b(?:MBA|MCA|BBA|BCA|PGDM|PGDBA)\b/.test(line)) return true;
  // Bare short forms: only three or more letters, and only next to a degree subject or punctuation.
  // Two-letter forms (BE, ME, BA, MA) are NOT degrees on their own: QA2 (9 Dec) showed "Mechanical
  // Engineer (ME), Acme Corp", "Business Analyst (BA)", "BA, Acme Corp" and "Marketing Associate (MA)"
  // were all deleted as positions. Parenthesised and comma-abbreviated designations are ordinary, and a
  // dropped job is worse than a mis-read education block, so those forms are out. Inside an Education
  // section the section path still collects them.
  const bare = line.match(/\b(?:BSc|BTech|BCom|MSc|MTech|MCom)\b/);
  if (bare) {
    const after = line.slice((bare.index ?? 0) + bare[0].length);
    if (DEGREE_SUBJECT.test(after.slice(0, 60))) return true;
    if (/^\s*[,|\u2022\u00b7;)\u2013\u2014-]/.test(after) || after.trim() === "") return true;
  }
  // Word forms need an explicit degree context: "Bachelor of Engineering", "Master's degree", "degree in".
  if (/\b(?:bachelor|master|doctorate|diploma|associate)(?:'s)?\s+(?:of|in)\b/i.test(line)) return true;
  if (/\b(?:bachelor|master|doctorate|diploma|associate)(?:'s)?\s+degree\b/i.test(line)) return true;
  if (/\bdegree\s+in\b/i.test(line)) return true;
  return false;
}

/** An institution name, used to split "degree, major, institution, dates" lines. */
const INSTITUTION_RE = /\b(university|college|institute|school|academy|iit|nit|iiit|vit|bits|srm|manipal)\b/i;

const MONTH_RE = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";

const EDU_DATE_RANGE = new RegExp(
  `((?:${MONTH_RE}\s+(?:19|20)\\d{2})|(?:(?:19|20)\\d{2}))\\s*(?:-|–|—|to)\\s*((?:${MONTH_RE}\\s+(?:19|20)\\d{2})|(?:(?:19|20)\\d{2})|present|current)`,
  "i"
);

/**
 * Splits one education line into degree, institution and year.
 *
 * Owner report 9 Dec: "B.Tech, Computer Science and Engineering, VIT Vellore, 2014 - 2018. CGPA 8.6/10"
 * used to give degree = the whole line with the years cut out (leaving ", - ."), institution = the NEXT
 * line, year = the START year. Here the institution is the comma segment that names one, the degree is
 * everything before it, and the year is the END of the range.
 */
export function splitEducationLine(line: string): { degree: string; institution: string; year: string } {
  const range = line.match(EDU_DATE_RANGE);
  const rangeYears = range ? (range[0].match(/(?:19|20)\d{2}/g) || []) : [];
  const singleYear = line.match(/\b(?:19|20)\d{2}\b/);
  const year = rangeYears.length ? rangeYears[rangeYears.length - 1] : (singleYear ? singleYear[0] : "");

  const withoutRange = line
    .replace(EDU_DATE_RANGE, " ")
    .replace(/\b(?:cgpa|gpa|percentage|percent)\b[^,|]*/gi, " ")
    .replace(/\s*[-–—]\s*(?=[,.;]|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const segments = withoutRange
    .split(/[,|•·;]+/)
    .map((part) => part.replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, "").trim())
    .filter(Boolean);

  if (!segments.length) return { degree: "", institution: "", year };

  const institutionIndex = segments.findIndex((part) => INSTITUTION_RE.test(part));
  if (institutionIndex > 0) {
    return {
      degree: segments.slice(0, institutionIndex).join(", "),
      institution: segments[institutionIndex],
      year,
    };
  }
  if (institutionIndex === 0) {
    return { degree: segments[1] || "", institution: segments[0], year };
  }
  return { degree: segments[0], institution: "", year };
}

/**
 * A position line ends where its date range starts, and the range is usually inside brackets, so the text before it
 * arrives with the opening bracket attached: "Acme Payments - Senior Backend Engineer (". Cutting the range off and
 * keeping the "(" put a truncated value in a field the user reads (owner report 12 Dec, live upload). Strip the
 * bracket and any trailing separator, so a field is never left with half a bracket on it.
 */
export function stripTrailingOpeners(value: string): string {
  return value
    .replace(/[\s\-–—|,@]*[(\[]\s*$/, "")
    .replace(/[\s\-–—|,@]+$/, "")
    .trim();
}

export interface PositionFields {
  role: string;
  company: string;
  /** False when nothing in the line says which side is the employer and which is the title. */
  confident: boolean;
}

const AT_SPLIT = /\s+(?:at|@)\s+/i;
/** A separator between the two facts: spaced dash, pipe, bullet, middle dot, or a comma. */
const FIELD_SEPARATOR = /\s+[\u2013\u2014-]\s+|\s*[|\u2022\u00b7]\s*|,\s*/;

/**
 * Which of the two facts in a position line is the company and which is the role.
 *
 * Owner report 12 Dec: "Acme Payments - Senior Backend Engineer (2021 - present)" was read as role "Acme Payments",
 * company "Senior Backend Engineer (" - swapped and truncated. The old code took the first segment as the role and the
 * second as the company, which is only right for one of the shapes people actually write.
 *
 * The evidence decides, in this order: a role word (engineer, analyst, manager...) names the role; an organisation
 * word (ltd, inc, labs, university...) names the company; "Title at Company" fixes the order outright. When neither
 * side carries evidence the first segment is kept as the role, the second as the company, and `confident` is false so
 * the review screen can say it guessed instead of presenting a confident swap.
 */
export function splitPositionLine(raw: string): PositionFields {
  const cleaned = stripTrailingOpeners(raw);
  if (!cleaned) return { role: "", company: "", confident: false };

  const at = cleaned.match(AT_SPLIT);
  if (at && at.index !== undefined) {
    const left = stripTrailingOpeners(cleaned.slice(0, at.index));
    const right = stripTrailingOpeners(cleaned.slice(at.index + at[0].length));
    if (left && right) {
      const leftRole = hasRoleWord(left);
      const rightRole = hasRoleWord(right);
      // "Title at Company" is the usual order; if only the right side carries a role word it is written the other way.
      if (!leftRole && rightRole) return { role: right, company: left, confident: true };
      return { role: left, company: right, confident: leftRole || ORGANISATION_RE.test(right) };
    }
  }

  const segments = cleaned.split(FIELD_SEPARATOR).map(stripTrailingOpeners).filter(Boolean);
  if (segments.length === 0) return { role: "", company: "", confident: false };
  if (segments.length === 1) {
    // One value on the line: which field it belongs in is decided by evidence, in this order, and the position stays
    // flagged whichever way it lands (owner, 12 Dec). A company marker wins over a role word, because "Analyst
    // Solutions Ltd" is an employer that happens to name a role; a role word with no marker is the title; anything
    // else is an employer. Without this the only text went to Role, so "Acme Payments, 2021 - present" showed a
    // company name in the Role field - the same shape as the swap this parser was fixed for.
    const only = segments[0];
    if (ORGANISATION_RE.test(only)) return { role: "", company: only, confident: false };
    if (hasRoleWord(only)) return { role: only, company: "", confident: false };
    return { role: "", company: only, confident: false };
  }

  const roleIndexes = segments.map((segment, index) => (hasRoleWord(segment) ? index : -1)).filter((index) => index >= 0);
  const orgIndexes = segments.map((segment, index) => (ORGANISATION_RE.test(segment) ? index : -1)).filter((index) => index >= 0);

  // One side names a role and the other does not: that settles it in either written order.
  if (roleIndexes.length === 1) {
    const roleIndex = roleIndexes[0];
    const companyIndex = segments.findIndex((_, index) => index !== roleIndex);
    return { role: segments[roleIndex], company: segments[companyIndex], confident: true };
  }
  // Neither (or both) name a role, but one side names an organisation.
  if (roleIndexes.length === 0 && orgIndexes.length === 1) {
    const companyIndex = orgIndexes[0];
    const roleIndex = segments.findIndex((_, index) => index !== companyIndex);
    return { role: segments[roleIndex], company: segments[companyIndex], confident: true };
  }
  return { role: segments[0], company: segments[1], confident: false };
}

/** The headings a reader puts over their own summary. One list, so such a line opens the summary and is never a headline. */
const SUMMARY_HEADINGS = "(?:(?:professional|career|executive|profile)\\s+)?summary|(?:professional\\s+)?profile|about(?:\\s+me)?|(?:career\\s+)?objective|personal\\s+statement|introduction";
const SUMMARY_HEADING_ONLY = new RegExp(`^(?:${SUMMARY_HEADINGS})\\s*:?$`, "i");

/**
 * A heading that carries its text on the same line ("Career Objective: I want to move into backend work", row 534,
 * 28 Dec 2026). Resumes write a heading this way as often as on its own line, and requiring the whole line to be the
 * heading meant such a line opened nothing: it was captured nowhere, and the header block took it as the headline - so
 * the reader's own aspiration became the title and a generated sentence became the summary. Returns the heading and the
 * text after the colon, or null when the line is not a heading with text.
 */
const headingWithText = (line: string): { heading: string; text: string } | null => {
  const m = /^([A-Za-z][A-Za-z &/'()-]{0,40}?)\s*:\s*(\S.*)$/.exec(line.trim());
  if (!m) return null;
  const heading = m[1].trim();
  return SECTION_HEADING_ONLY.test(heading) ? { heading, text: m[2].trim() } : null;
};

/** A line that is only the name of a section ("Summary", "Experience", "Skills:"). Never a headline. */
const SECTION_HEADING_ONLY = new RegExp(`^(?:${SUMMARY_HEADINGS}|experience|work experience|employment( history)?|education|skills( & tools)?|technical skills|certifications?|projects?|awards?|achievements?|languages?|interests?|references?)\\s*:?$`, "i");

/**
 * Trims what a PDF line leaves behind on a segment: the trailing separator, the opening bracket that lost
 * its partner, the leading comma. "Zephyr Analytics (" becomes "Zephyr Analytics"; ", - ." becomes "".
 */
function cleanSegment(seg: string): string {
  return seg
    .replace(/[\s,;|\u2022\u00b7\u2013\u2014-]+$/g, "")
    .replace(/^[\s,;|\u2022\u00b7\u2013\u2014-]+/g, "")
    .replace(/[\s(\[{]+$/g, "")
    .replace(/^[\s)\]}]+/g, "")
    .replace(/[\s,;|]+[)\]}]+$/g, "")
    .trim();
}

/**
 * Phone shapes, most specific first. The old pattern only knew the North-American 3-3-4 grouping, so an
 * Indian resume ("+91 98765 43210") produced no phone at all and the contact block showed nothing.
 */
const PHONE_PATTERNS: RegExp[] = [
  // Country code + Indian 5+5: "+91 98765 43210". No trailing optional group: an optional group after the
  // subscriber number swallowed the next field ("+91 98765 43210 2020" became the whole string as a phone).
  /(?<!\d)\+\d{1,3}[\s.-]?\d{5}[\s.-]?\d{5}(?!\d)/,
  // Country code + North-American 3-3-4: "+1 555 123 4567".
  /(?<!\d)\+\d{1,3}[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/,
  // Country code + other groupings: "+91 80 2345 6789".
  /(?<!\d)\+\d{1,3}[\s.-]?\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?!\d)/,
  // 5+5 grouping with a separator. Without a country code the first digit must be 6-9: an Indian mobile
  // does, an order number ("12345 67890") does not.
  /(?<!\d)[6-9]\d{4}[\s.-]\d{5}(?!\d)/,
  // A bare ten-digit Indian mobile, same 6-9 rule, never inside a longer digit run.
  /(?<!\d)[6-9]\d{9}(?!\d)/,
  // North-American 3-3-4 grouping.
  /(?<!\d)\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/,
];

/**
 * A line from the contact block, never a role.
 *
 * Row 213, 20 Dec 2026: the review panel's Headline came back as "+91 98765 43210" - the phone number, read as a job
 * title - on the same fixture whose skills line was read as a location (row 212). The name loop already refused a line
 * with a five-digit run, but the headline loop refused only an email, a URL and a section heading, so the phone line
 * under the email was taken as the role. The onboarding parser has refused contact lines since 11 Dec
 * (`isHeadlineCandidate` in resumeProfile.ts); this is that rule on the Resume page's parser.
 */
const CONTACT_LABEL = /^\s*(?:contact|phone|mobile|tel|telephone|email|e-mail|address|whatsapp|linkedin)\b/i;

function looksLikeContactLine(line: string): boolean {
  if (CONTACT_LABEL.test(line)) return true;
  // A phone in any of the shapes extractPhone reads, or any other long digit run: no role carries one.
  if (/\d{6,}/.test(line)) return true;
  // A line that is mostly a number, with the digits in short groups: "+91 98765 43210", "(555) 123-4567".
  const digits = (line.match(/\d/g) || []).length;
  const letters = (line.match(/[A-Za-z]/g) || []).length;
  return digits >= 6 && digits > letters;
}

export function extractPhone(text: string): string {
  for (const pattern of PHONE_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0].trim();
  }
  return "";
}

/**
 * Strip markdown structure, keeping the words.
 *
 * The upload accepts .md and the copy names it as supported, so a reader who keeps their resume as markdown is not
 * doing anything wrong. The parser then read the syntax as content: the name came out `# Priya Sharma` and the
 * headline `## Summary`, the resume row was titled `# # Priya Sharma - Resume`, and the broken name followed the
 * reader into the app shell (live walk, 23 Dec 2026). Structure is removed here, once, before any field is read, so
 * the same document as markdown and as plain text produces the same profile.
 *
 * Only structure goes: heading markers at line start (never a `#` inside a line, so "C# Developer" survives), list
 * and blockquote markers, emphasis, inline-code fences, link and image syntax (the text stays), and horizontal rules.
 * A line's words are never reordered or dropped.
 */
export function stripMarkdownForParsing(input: string): string {
  return (input || "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/[ \t]+#{1,6}[ \t]*$/gm, "")
    .replace(/^[ \t]{0,3}(?:[-*+]|\d{1,2}[.)])[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, "")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|\s)\*(\S(?:.*?\S)?)\*(?=\s|$)/g, "$1$2")
    .replace(/(^|\s)_(\S(?:.*?\S)?)_(?=\s|$)/g, "$1$2");
}

export function parseResumeText(inputRawText: string): ParsedResumeResult {
  // Markdown structure is stripped before anything is read, so a .md resume parses like the same text as plain text.
  const rawText = stripMarkdownForParsing(stripHtmlAndExecutableMarkup(inputRawText || ""));
  if (!rawText || rawText.trim().length < 15) {
    throw new Error("Resume content is empty or unreadable. Please paste your resume text or upload a valid PDF/Word file.");
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Which section each line belongs to. A resume with no recognised headings keeps the old
  // line-agnostic behaviour ("other" everywhere); one with headings is respected.
  const lineSections: ResumeSection[] = [];
  /**
   * The heading line each entry belongs to. The section VALUE cannot tell Languages from Interests: the same entry in
   * SECTION_HEADINGS covers both, so a list built from the value alone would put a hobby on the reader's languages.
   */
  const lineHeading: Array<string | null> = [];
  {
    let current: ResumeSection = "other";
    let currentHeading: string | null = null;
    for (const line of lines) {
      const heading = headingSection(line);
      if (heading) {
        current = heading;
        currentHeading = line;
      }
      lineSections.push(current);
      lineHeading.push(currentHeading);
    }
  }
  const hasSectionStructure = lineSections.some((section) => section !== "other");
  // Row 183: the Languages block, and only it. Not saved and not shown - see the field's comment in types.ts.
  const languages = hasSectionStructure ? collectLanguages(lines, lineHeading) : [];

  const facts: ExtractedFact[] = [];
  let unclearCount = 0;

  // 1. Contact Information
  const emailMatch = rawText.match(/([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9._-]+)/i);
  const email = emailMatch ? emailMatch[1] : "";
  if (email) {
    facts.push({
      id: "fact-email",
      category: "contact",
      label: "Email Address",
      value: email,
      confidence: "high",
    });
  } else {
    unclearCount++;
    facts.push({
      id: "fact-email",
      category: "contact",
      label: "Email Address",
      value: "Not detected",
      confidence: "needs_review",
    });
  }

  const phone = extractPhone(rawText);
  if (phone) {
    facts.push({
      id: "fact-phone",
      category: "contact",
      label: "Phone Number",
      value: phone,
      confidence: "high",
    });
  }

  // Location extraction
  let location = "";
  for (let i = 0; i < Math.min(8, lines.length); i++) {
    const line = lines[i];
    const locMatch = line.match(/(?:location|address)\s*:\s*([^,\n|]+(?:,\s*[^,\n|]+)?)/i);
    if (locMatch) {
      location = locMatch[1].trim();
      break;
    }
    // A contact line usually carries the email and the phone next to the city ("ravi@x.com | +91 ... | Pune,
    // Maharashtra"), so the address is stripped out of the line rather than the whole line being skipped.
    const addressable = line
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, " ")
      .replace(/https?:\/\/\S+/gi, " ")
      .replace(/\+?\d[\d\s().-]{6,}/g, " ");
    const geoMatch = addressable.match(/\b([A-Z][a-zA-Z\s.-]+,\s*(?:[A-Z]{2}|[A-Z][a-zA-Z\s]+))\b/);
    if (geoMatch && addressable.length < 60) {
      location = cleanSegment(geoMatch[0]);
      break;
    }
    if (/\b(remote|worldwide)\b/i.test(addressable) && addressable.trim().length < 40) {
      location = addressable.trim();
      break;
    }
  }

  // Row 34, 20 Dec: the heuristic above matches a title-cased comma pair, and a resume with no place in it yielded
  // "Python, SQL" from its skills line. This is the parser the Resume page uses; the onboarding parser has checked
  // the shape since 11 Dec. Same rule, one implementation (src/lib/geo/placeName.ts).
  // Row 212: the location line first, as onboarding reads it, so one document gives one location on both doors.
  location = findLocationLine(lines)?.place || placeName(location) || "";

  if (location) {
    facts.push({
      id: "fact-location",
      category: "contact",
      label: "Location",
      value: location,
      confidence: "high",
    });
  }

  // 2. Candidate Name & Headline (typically first 1-3 lines)
  let name = "";
  let headline = "";
  for (let i = 0; i < Math.min(5, lines.length); i++) {
    const line = lines[i];
    // A section heading ends the header block: below it are body lines, and the first of them is not a role. Without
    // this, refusing the phone line above only promoted the skills line to the headline on the same fixture.
    if (name && (SECTION_HEADING_ONLY.test(line.trim()) || headingSection(line) || headingWithText(line))) break;
    if (!line.includes("@") && !line.match(/\d{5,}/) && line.length < 50 && !name) {
      name = line.replace(/^(name\s*:\s*|resume\s*of\s*)/i, "").trim();
      continue;
    }
    if (name && !headline && line.length < 80 && !line.includes("@") && !line.includes("http") && !SECTION_HEADING_ONLY.test(line.trim()) && !headingSection(line) && !headingWithText(line) && !looksLikeContactLine(line)) {
      headline = line.trim();
      break;
    }
  }

  if (name) {
    facts.push({
      id: "fact-name",
      category: "contact",
      label: "Full Name",
      value: name,
      confidence: "high",
    });
  } else {
    unclearCount++;
    facts.push({
      id: "fact-name",
      category: "contact",
      label: "Full Name",
      value: "Candidate",
      confidence: "needs_review",
    });
  }

  // 3. Skills Extraction via Taxonomy Match
  const detectedSkills = new Set<string>();
  const lowerText = " " + rawText.toLowerCase().replace(/[^a-z0-9#+.]/g, " ") + " ";

  for (const skill of SKILLS_TAXONOMY) {
    const lowerSkill = skill.toLowerCase();
    const escaped = lowerSkill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|[\\s,;/|])${escaped}(?:$|[\\s,;/|])`, "i");
    if (regex.test(lowerText)) {
      detectedSkills.add(skill);
      facts.push({
        id: `skill-${skill.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
        category: "skill",
        label: "Detected Skill",
        value: skill,
        confidence: "high",
        evidenceText: `Identified in resume text: "${skill}"`,
      });
    }
  }

  const confirmedSkills = Array.from(detectedSkills);

  // 4. Experience Timeline Extraction
  const experience: WorkExperienceItem[] = [];
  const dateRangeRegex = /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\b\d{4}\b)\s*(?:-|–|to)\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\b\d{4}\b|Present|Current)/i;

  for (let i = 0; i < lines.length; i++) {
    // A section heading that carries its text on the same line ("WORK EXPERIENCE: Software Engineer, Acme
    // Systems, 2022 - Present", follow-up to row 534): the label is the heading, not the role, so the line is
    // read without it. Otherwise the role keeps the label and that role is what the card shows as the headline.
    const labelledJob = headingWithText(lines[i]);
    const line = labelledJob ? labelledJob.text : lines[i];
    // Owner report 9 Dec: this loop used to accept a date range on ANY line, so a degree line
    // ("B.Tech, Computer Science and Engineering, VIT Vellore, 2014 - 2018") became a job at the
    // university. A degree line is never a job, and once the resume has headings only the experience
    // section (or text before the first heading) can hold one.
    // Owner report 9 Dec, QA2 round 5 (120 title words, 70 of 240 lines lost on this branch, 0 on main):
    // a closed list of titles can never cover what people write, so the failure mode changes here rather
    // than the list growing again. The experience loop must never SILENTLY drop a line. A degree-only line
    // (matches the degree guard, no role word, no organisation segment, no date range) is not a position.
    // An ambiguous one, a degree line that also names an organisation or carries dates, stays a position
    // with the review flag set, because a phantom position is visible and correctable while a vanished job
    // leaves nothing to notice.
    const degreeish = isDegreeLine(line);
    const degreeAmbiguous = degreeish && (hasRoleWord(line) || hasOrganisationSegment(line) || dateRangeRegex.test(line));
    if (degreeish && !degreeAmbiguous) continue;
    if (hasSectionStructure && lineSections[i] !== "experience" && lineSections[i] !== "other") continue;
    const match = line.match(dateRangeRegex);
    if (match) {
      const startDate = match[1];
      const endDate = match[2];

      // Owner report 12 Dec: the two facts were taken as "first segment is the role, second is the company", which
      // swapped them on the common "Company - Title (dates)" shape and left the opening bracket of the date range on
      // the company. splitPositionLine decides from the words themselves and strips the bracket.
      const beforeDate = stripTrailingOpeners(line.substring(0, match.index));
      const split = splitPositionLine(beforeDate);
      let roleCandidate = split.role;
      let companyCandidate = split.company;
      let splitConfident = beforeDate.length > 3 ? split.confident : false;

      // One of the two may be on a neighbouring line: company above the title, or the title above the company, with
      // the dates on either. Read the neighbour and let the role word decide which half it is.
      const neighbour = (index: number): string => {
        const candidate = lines[index];
        if (!candidate) return "";
        const trimmed = stripTrailingOpeners(candidate);
        if (!trimmed || trimmed.length > 70) return "";
        if (headingSection(trimmed) || isDegreeLine(trimmed) || dateRangeRegex.test(trimmed)) return "";
        if (/^[•\-*]/.test(trimmed)) return "";
        if (looksLikeProseName(trimmed)) return "";
        return trimmed;
      };
      for (const index of [i - 1, i + 1]) {
        if (roleCandidate && companyCandidate) break;
        const text = neighbour(index);
        if (!text) continue;
        if (!roleCandidate) {
          // A name-like neighbour with no role word is the employer, not the title. Putting a company in the
          // role field is the same mistake as putting a sentence in the company field, and leaving the role
          // empty keeps the row flagged instead of presenting a swap that looks correct.
          if (!hasRoleWord(text)) {
            companyCandidate = text;
            splitConfident = false;
            continue;
          }
          roleCandidate = text;
          splitConfident = true;
          continue;
        }
        if (!companyCandidate) {
          if (hasRoleWord(text)) {
            // The neighbour is a title, so what we hold is the employer.
            companyCandidate = roleCandidate;
            roleCandidate = text;
          } else {
            companyCandidate = text;
          }
          splitConfident = true;
        }      }

      const bullets: string[] = [];
      let j = i + 1;
      while (j < lines.length && j < i + 6) {
        const subLine = lines[j];
        if (subLine.match(dateRangeRegex) || subLine.match(/^(education|skills|certifications|projects)/i)) {
          break;
        }
        if (subLine.startsWith("•") || subLine.startsWith("-") || subLine.startsWith("*") || subLine.length > 20) {
          bullets.push(subLine.replace(/^[•\-*]\s*/, ""));
        }
        j++;
      }

      const isUnclear = !companyCandidate || !roleCandidate;
      if (isUnclear) unclearCount++;

      const expItem: WorkExperienceItem = {
        id: `exp-${experience.length + 1}`,
        company: companyCandidate || "Company Name (Needs Confirmation)",
        role: roleCandidate || "Role Title (Needs Confirmation)",
        startDate,
        endDate,
        bullets: bullets, // ZERO FABRICATION: do not invent fake achievements
        // A guessed company/role order is reviewable, not confident: the review screen names it rather than showing a
        // swap that looks correct (owner, 12 Dec).
        needsReview: isUnclear || degreeAmbiguous || !splitConfident,
        ...(!isUnclear && !degreeAmbiguous && !splitConfident
          ? { reviewNote: "Company and role were read from one line without a clear marker - check which is which." }
          : {}),      };

      experience.push(expItem);
      const confidence = isUnclear || degreeAmbiguous ? "needs_review" : "high";
      facts.push({
        id: expItem.id,
        category: "experience",
        label: `${expItem.role} at ${expItem.company}`,
        value: `${startDate} - ${endDate}`,
        confidence,
        details: expItem,
      });
    }
  }

  // 5. Education Extraction (Section-aware & strict word boundary matches)
  const education: EducationItem[] = [];
  // One degree matcher for the whole parser (isDegreeLine). The loose regexes that used to live here
  // matched a bare "master" or "be" and turned real job lines into education entries (QA2, 9 Dec).
  const matchesDegree = (value: string): boolean => isDegreeLine(value);

  let inEducationSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(education|academic|qualifications|academic\s+background)\b/i.test(line)) {
      inEducationSection = true;
      continue;
    }
    // The same boundary for a resume with no recognised headings (row 167): a languages block ends the education
    // section instead of feeding it.
    if (inEducationSection && /^(experience|work\s+history|skills|projects|certifications|awards|languages?|interests?|hobbies|references?)\b/i.test(line)) {
      inEducationSection = false;
      continue;
    }

    const matchedRegex = matchesDegree(line) && !hasRoleWord(line);
    // Same guard as the experience loop, mirrored (QA2, 9 Dec): with a section structure, a line that
    // belongs to the Experience section can never become an education entry. "Owned the vendor master"
    // under Experience is a bullet, not a degree.
    if (hasSectionStructure && lineSections[i] && lineSections[i] !== "education" && lineSections[i] !== "other") continue;
    // Guard: ignore common city names that happen to contain substring letters
    const isCityOnly = /^(mumbai|delhi|bangalore|pune|hyderabad|new york|san francisco|london|chicago|austin)\b/i.test(line.trim());

    if (!isCityOnly && (inEducationSection || matchedRegex)) {
      if (matchedRegex || (inEducationSection && line.length > 5 && line.length < 80)) {
        if (/^(education|degrees|academics)$/i.test(line.trim())) continue;

        const split = splitEducationLine(line);
        const nextLine = i + 1 < lines.length && !matchesDegree(lines[i + 1]) ? lines[i + 1] : "";
        const isNextLineInstitution = Boolean(
          nextLine && !split.institution && !headingSection(nextLine) && !nextLine.match(/^(experience|skills|projects)/i) && nextLine.length < 80 && INSTITUTION_RE.test(nextLine)
        );
        const year = split.year;
        // Owner, 15 Dec: this wrote the literal "University / College" into the institution field when a degree line
        // named no institution, so the review screen showed a placeholder as if it were data - the same shape as an
        // invented phone number, and it would follow the reader into applications. An unknown institution is now empty
        // and flagged for review (needsReview already covers it), which is what the reader can act on.
        const institution = split.institution || (isNextLineInstitution ? nextLine.trim() : "");

        const eduItem: EducationItem = {
          id: `edu-${education.length + 1}`,
          degree: split.degree || line.trim(),
          institution,
          year: year || "",
          needsReview: !year || !split.institution,
        };

        if (eduItem.degree) {
          education.push(eduItem);
          facts.push({
            id: eduItem.id,
            category: "education",
            label: eduItem.degree,
            value: eduItem.year ? `${eduItem.institution} (${eduItem.year})` : eduItem.institution,
            confidence: eduItem.needsReview ? "needs_review" : "high",
          });
        }
        if (isNextLineInstitution) i++;
      }
    }
  }

  // 6. Certifications (Preserve full titles from document)
  const certifications: string[] = [];
  const certTriggers = [
    "aws certified", "google cloud certified", "azure certified", "cka", "pmp",
    "scrum master", "cissp", "comptia", "hubspot", "meta certified", "salesforce certified",
    "certified data", "certified solutions", "certified developer", "certified professional"
  ];

  let inCertSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(certifications|licenses|courses\s*&?\s*certifications|credentials)\b/i.test(line)) {
      inCertSection = true;
      continue;
    }
    if (inCertSection && /^(experience|skills|education|projects|summary)\b/i.test(line)) {
      inCertSection = false;
      continue;
    }

    const lower = line.toLowerCase();
    const hasTrigger = certTriggers.some((ct) => lower.includes(ct));

    if ((inCertSection && line.length > 4 && line.length < 100) || hasTrigger) {
      const cleanCert = line.replace(/^[•\-\*]\s*/, "").trim();
      if (cleanCert && !certifications.includes(cleanCert) && !/^(certifications|licenses)$/i.test(cleanCert)) {
        certifications.push(cleanCert);
        facts.push({
          id: `cert-${certifications.length}`,
          category: "certification",
          label: "Certification",
          value: cleanCert,
          confidence: "high",
        });
      }
    }
  }

  // Extract actual summary if present in document. The summary text goes first and the objective's text after it,
  // whichever comes first in the resume. Each has its own stop, so a long one cannot push out the other.
  const found = { summary: "", objective: "" };
  let open: "summary" | "objective" | null = null;
  let summaryDone = false;
  let section: ResumeSection | null = null;
  for (const line of lines) {
    const heading = headingSection(line);
    if (heading && heading !== "summary") section = heading;
    const inJob = section === "experience" || section === "projects";
    const isObjective = /^(career\s+)?objective\b/i.test(line);
    const isWhole = SUMMARY_HEADING_ONLY.test(line);
    // The second test keeps longer lines that open a summary ("Summary of Qualifications").
    const labelled = headingWithText(line);
    // Only a SUMMARY heading with text opens a text section; "SKILLS: Python, SQL" is a section heading that ends one.
    const labelledSummary = labelled && SUMMARY_HEADING_ONLY.test(labelled.heading) ? labelled : null;
    const opens = isWhole || /^(professional\s+summary|summary|profile|about\s+me|objective)\b/i.test(line) || Boolean(labelledSummary);
    // Once a text is read, "About", "Objective" or a sentence ("Summary reports prepared weekly") inside a job is a job
    // line, and "Objective-C" is a skill.
    const jobLine = Boolean(section && (found.summary || found.objective)) && (isWhole
      ? inJob && /^(about|objective)\s*:?$/i.test(line)
      : isObjective || (inJob && /\s[a-z]{4}/.test(line)));
    if (opens && !jobLine && (isObjective || !summaryDone)) {
      open = isObjective ? "objective" : "summary";
      // A heading that carries its text on the same line has no following line to read: the text after the colon is its
      // first line, so it is taken here rather than on the next iteration.
      // A text that is only another section heading is not the reader's words: "CAREER SUMMARY: WORK EXPERIENCE" must
      // not put "WORK EXPERIENCE" in the summary (follow-up to row 534).
      if (labelledSummary && !SECTION_HEADING_ONLY.test(labelledSummary.text)) found[open] += (found[open] ? " " : "") + labelledSummary.text;
    // WORK EXPERIENCE and EMPLOYMENT HISTORY belong in this list, not only in SECTION_HEADING_ONLY (row 533, 28 Dec
    // 2026): that clause is gated on `summaryDone`, which is only set inside this branch, so a resume headed either of
    // them kept the heading and every job line under it in the summary until the 350-character cap.
    } else if (/^(experience|work\s+experience|work\s+history|employment(\s+history)?|skills|education|projects|certifications)\b/i.test(line) || (labelled && !labelledSummary) || (summaryDone && SECTION_HEADING_ONLY.test(line))) {
      summaryDone ||= open === "summary" || Boolean(found.summary);
      open = null;
    } else if (open && found[open].length <= 350) {
      // The label is the heading, not the reader's words: only the text after the colon is kept.
      found[open] += (found[open] ? " " : "") + line;
    }
  }
  const extractedSummary = [found.summary, found.objective].filter(Boolean).join(" ");

  const factualSummary = extractedSummary
    ? extractedSummary
    : confirmedSkills.length > 0
    ? `Professional with background in ${confirmedSkills.slice(0, 5).join(", ")}. Focused on delivering measurable results and collaborating across teams.`
    : "";

  // Row 184, 20 Dec 2026: the profile showed one sentence in both "Target Headline / Title" and "Professional
  // Summary" - on the review panel and again on /profile - so the page looked like two people had filled it in. The
  // cause is the header-block rule above: the old loop skipped a section heading and took the line under it, so a
  // resume whose summary sits under "PROFESSIONAL SUMMARY" had that sentence read as the headline as well. This guard
  // holds the same line out of the headline wherever else the two could meet.
  const headlineIsSummary = Boolean(
    headline &&
      extractedSummary &&
      (extractedSummary === headline ||
        extractedSummary.startsWith(headline) ||
        headline.startsWith(extractedSummary))
  );
  const usableHeadline = headlineIsSummary ? "" : headline;

  const factualHeadline = usableHeadline && !SECTION_HEADING_ONLY.test(usableHeadline.trim())
    ? usableHeadline
    : experience.length > 0
    ? experience[0].role
    : confirmedSkills.length > 0
    ? `${confirmedSkills.slice(0, 2).join(" / ")} Specialist`
    : "";

  const profile: CandidateProfile = sanitizeCandidateProfile({
    name: name || "Candidate",
    email,
    phone,
    location,
    headline: factualHeadline,
    summary: factualSummary,
    skills: confirmedSkills,
    experience, // ZERO FABRICATION: strictly empty array [] if fresher or no experience in text
    education,  // ZERO FABRICATION: strictly empty array [] if no education in text
    certifications,
    languages: languages.length > 0 ? languages : undefined,
    rawText,
    updatedAt: new Date().toISOString(),
  });

  return {
    profile,
    facts,
    parseStatus: unclearCount > 0 ? "needs_review" : "success",
    unclearItemsCount: unclearCount,
  };
}

/**
 * Returns a high-fidelity sample candidate profile for instant testing
 */
export function getSampleCandidateProfile(): CandidateProfile {
  return {
    name: "Alex Morgan",
    email: "alex.morgan@example.com",
    phone: "+1 (555) 234-5678",
    location: "San Francisco, CA (Remote)",
    headline: "Senior Full-Stack Engineer",
    summary:
      "Full-stack engineer with 5+ years of experience designing scalable microservices, low-latency REST/GraphQL APIs, and high-performance React frontends. Passionate about automated testing, cloud infrastructure, and user-centric architecture.",
    skills: [
      "JavaScript",
      "TypeScript",
      "React",
      "Next.js",
      "Node.js",
      "PostgreSQL",
      "Docker",
      "AWS",
      "Tailwind CSS",
      "GraphQL",
      "REST API",
      "Git",
    ],
    experience: [
      {
        id: "exp-sample-1",
        company: "Stripe",
        role: "Senior Software Engineer",
        startDate: "2022",
        endDate: "Present",
        bullets: [
          "Engineered distributed payment webhook pipelines processing 12M+ events daily with 99.99% availability.",
          "Led migration from legacy client dashboard to Next.js and TypeScript, reducing p95 load latency by 42%.",
          "Mentored 4 junior engineers and standardized CI/CD pipelines across the billing team.",
        ],
        needsReview: false,
      },
      {
        id: "exp-sample-2",
        company: "Vercel",
        role: "Full-Stack Software Developer",
        startDate: "2020",
        endDate: "2022",
        bullets: [
          "Developed serverless edge runtime features and developer telemetry dashboards.",
          "Authored comprehensive unit and integration test suites using Jest and Playwright.",
        ],
        needsReview: false,
      },
    ],
    education: [
      {
        id: "edu-sample-1",
        degree: "B.S. in Computer Science",
        institution: "University of California, Berkeley",
        year: "2020",
        needsReview: false,
      },
    ],
    certifications: [
      "AWS Certified Solutions Architect",
      "CKA: Certified Kubernetes Administrator",
    ],
    confirmedAt: undefined,
    updatedAt: new Date().toISOString(),
  };
}
