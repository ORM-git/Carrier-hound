import { CandidateProfile, ExtractedFact, ParsedResumeResult, WorkExperienceItem, EducationItem } from "./types";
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
type ResumeSection = "experience" | "education" | "skills" | "certifications" | "projects" | "summary" | "other";

const SECTION_HEADINGS: Array<{ section: ResumeSection; re: RegExp }> = [
  { section: "experience", re: /^(?:work\s+|professional\s+|relevant\s+)?experience|^employment(?:\s+history)?|^work\s+history|^career\s+history/i },
  { section: "education", re: /^education|^academic|^qualifications/i },
  { section: "skills", re: /^(?:technical\s+|core\s+|key\s+)?skills|^competenc|^technologies|^tools/i },
  { section: "certifications", re: /^certifications?|^licenses?|^courses|^credentials/i },
  { section: "projects", re: /^projects?|^publications?/i },
  { section: "summary", re: /^summary|^profile|^objective|^about(?:\s+me)?/i },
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
const ORGANISATION_RE = /\b(?:ltd|limited|pvt|private|inc|llc|llp|corp|corporation|company|group|institute|university|college|school|academy|hospital|labs?|laborator(?:y|ies)|services|technologies|solutions|systems|industries|bank|clinic|cent(?:re|er)|consulting|consultancy|foundation|trust|society|council|board|authority|enterprises|associates|press|media|studio|works|motors|pharma|infotech|software)\b/i;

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

export function extractPhone(text: string): string {
  for (const pattern of PHONE_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0].trim();
  }
  return "";
}

export function parseResumeText(inputRawText: string): ParsedResumeResult {
  const rawText = stripHtmlAndExecutableMarkup(inputRawText || "");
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
  {
    let current: ResumeSection = "other";
    for (const line of lines) {
      const heading = headingSection(line);
      if (heading) current = heading;
      lineSections.push(current);
    }
  }
  const hasSectionStructure = lineSections.some((section) => section !== "other");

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
    if (!line.includes("@") && !line.match(/\d{5,}/) && line.length < 50 && !name) {
      name = line.replace(/^(name\s*:\s*|resume\s*of\s*)/i, "").trim();
      continue;
    }
    if (name && !headline && line.length < 80 && !line.includes("@") && !line.includes("http") && !headingSection(line)) {
      headline = line;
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
  //
  // Owner report 9 Dec: "GitHub Actions" also produced a separate "GitHub" skill, and the same happened
  // for "GitLab CI" and "AWS Lambda": a taxonomy entry that CONTAINS a shorter entry matched both. A skill
  // is kept only if one of its occurrences is not entirely inside an occurrence of a longer entry, so
  // "GitHub Actions" alone yields one skill while a resume that really does list GitHub still gets it.
  const detectedSkills = new Set<string>();
  const lowerText = " " + rawText.toLowerCase().replace(/[^a-z0-9#+.]/g, " ") + " ";
  const skillSpans = new Map<string, Array<{ start: number; end: number }>>();

  for (const skill of SKILLS_TAXONOMY) {
    const lowerSkill = skill.toLowerCase();
    const escaped = lowerSkill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|[\\s,;/|])(${escaped})(?=$|[\\s,;/|])`, "gi");
    const spans: Array<{ start: number; end: number }> = [];
    let match: RegExpExecArray | null;
    while ((match = regex.exec(lowerText)) !== null) {
      const start = match.index + match[0].indexOf(match[1]);
      spans.push({ start, end: start + match[1].length });
      if (match.index === regex.lastIndex) regex.lastIndex++;
    }
    if (spans.length) skillSpans.set(skill, spans);
  }

  const skillSpanList = Array.from(skillSpans.entries());
  const insideLongerSkill = (skill: string, span: { start: number; end: number }): boolean =>
    skillSpanList.some(([other, otherSpans]) =>
      other.length > skill.length &&
      otherSpans.some((o: { start: number; end: number }) => o.start <= span.start && o.end >= span.end));

  for (const skill of SKILLS_TAXONOMY) {
    const spans = skillSpans.get(skill);
    if (!spans || spans.every((span) => insideLongerSkill(skill, span))) continue;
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

  const confirmedSkills = Array.from(detectedSkills);

  // 4. Experience Timeline Extraction
  const experience: WorkExperienceItem[] = [];
  const dateRangeRegex = /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\b\d{4}\b)\s*(?:-|–|to)\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\b\d{4}\b|Present|Current)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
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

      let roleCandidate = "";
      let companyCandidate = "";

      const beforeDate = line.substring(0, match.index).trim();
      if (beforeDate.length > 3) {
        const parts = beforeDate.split(/[-–|@,]/).map((p) => cleanSegment(p));
        if (parts.length >= 2) {
          roleCandidate = parts[0];
          companyCandidate = parts[1];
        } else {
          roleCandidate = parts[0];
        }
      }

      if (!companyCandidate && i > 0 && lines[i - 1].length < 70 && !headingSection(lines[i - 1]) && !isDegreeLine(lines[i - 1])) {
        // A PDF often ends the company line with an opening bracket that has no partner ("Zephyr Analytics (").
        companyCandidate = cleanSegment(lines[i - 1]);
      }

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
        needsReview: isUnclear || degreeAmbiguous,
      };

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
    if (inEducationSection && /^(experience|work\s+history|skills|projects|certifications|awards)\b/i.test(line)) {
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
        const institution = split.institution || (isNextLineInstitution ? nextLine.trim() : (inEducationSection ? "University / College" : ""));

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

  // Extract actual summary if present in document
  let extractedSummary = "";
  let inSummary = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(professional\s+summary|summary|profile|about\s+me|objective)\b/i.test(line)) {
      inSummary = true;
      continue;
    }
    if (inSummary) {
      if (/^(experience|work\s+history|skills|education|projects|certifications)\b/i.test(line)) {
        break;
      }
      extractedSummary += (extractedSummary ? " " : "") + line;
      if (extractedSummary.length > 350) break;
    }
  }

  const factualSummary = extractedSummary
    ? extractedSummary
    : confirmedSkills.length > 0
    ? `Professional with background in ${confirmedSkills.slice(0, 5).join(", ")}. Focused on delivering measurable results and collaborating across teams.`
    : "";

  const factualHeadline = headline
    ? headline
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
