/**
 * Offline test for the iCIMS adapter. Fixture page 0 is a trimmed LIVE copy (careers-here.icims.com job search, 2026-12-02, first 2 of 56 cards).
 * Run: npx tsx scripts/test-icims-adapter.ts
 */
import assert from "assert";
import { IcimsAdapter, parseIcimsCards } from "./adapters/icims";

const PAGE0 = "<html><body><ul class=\"container-fluid iCIMS_JobsTable\">\n<li class=\"iCIMS_JobCardItem\">\n<div class=\"row\">\n<div class=\"col-xs-6 header left\">\n<span class=\"sr-only field-label\">Job Locations</span>\n<span >\nIN-Mumbai</span>\n</div>\n<div class=\"col-xs-6 header right\">\n</div>\n<div class=\"col-xs-12 title\">\n<a href=\"https://careers-here.icims.com/jobs/85335/sr-finance-manager/job?in_iframe=1\" class=\"iCIMS_Anchor\" title=\"85335 - Sr Finance Manager\">\n<span class=\"sr-only field-label\">Requisition Title</span>\n<h3 >\nSr Finance Manager</h3>\n</a>\n</div>\n<div class=\"col-xs-12 description\">\nSUMMARY OF JOB\nLead and develop the India-based FP&amp;A analytical capability, driving financial systems integration, three-statement financial modeling, and management and shareholder reporting. Build scalable processes through standardization, automation, and AI adoption, while ensuring data quality and reporting accuracy. Support global FP&amp;A with advanced analytics, forecasting consolidation, and specialized financial topics.</div>\n<div class=\"col-xs-12 additionalFields\">\n<dl class=\"iCIMS_JobHeaderGroup\">\n<div class=\"iCIMS_JobHeaderTag\">\n<dt class=\"iCIMS_JobHeaderField\">Requisition ID</dt>\n<dd class=\"iCIMS_JobHeaderData\"><span >\n2026-85335</span>\n</dd>\n</div>\n<div class=\"iCIMS_JobHeaderTag\">\n<dt class=\"iCIMS_JobHeaderField\">Category</dt>\n<dd class=\"iCIMS_JobHeaderData\"><span >\nCorporate</span>\n</dd>\n</div>\n</dl>\n</div>\n</div>\n</li><li class=\"iCIMS_JobCardItem\">\n<div class=\"row\">\n<div class=\"col-xs-6 header left\">\n<span class=\"sr-only field-label\">Job Locations</span>\n<span >\nCZ-Brno | CZ-Praha 8-Karlin | PL-Krakow</span>\n</div>\n<div class=\"col-xs-6 header right\">\n</div>\n<div class=\"col-xs-12 title\">\n<a href=\"https://careers-here.icims.com/jobs/85274/ai-product-owner/job?in_iframe=1\" class=\"iCIMS_Anchor\" title=\"85274 - AI Product Owner\">\n<span class=\"sr-only field-label\">Requisition Title</span>\n<h3 >\nAI Product Owner</h3>\n</a>\n</div>\n<div class=\"col-xs-12 description\">\nAbout the Team\nThe Responsible AI team enables the safe and responsible development, deployment, and use of AI across HERE. The team brings together governance, risk, product, and engineering expertise to translate Responsible AI policies and requirements into practical processes, controls, and reusable technical capabilities. Its work spans AI governance, impact assessments, guardrails, policy enforcement, monitoring, evaluation, agent identity, and other capabilities essential to the responsible operation of AI...</div>\n<div class=\"col-xs-12 additionalFields\">\n<dl class=\"iCIMS_JobHeaderGroup\">\n<div class=\"iCIMS_JobHeaderTag\">\n<dt class=\"iCIMS_JobHeaderField\">Requisition ID</dt>\n<dd class=\"iCIMS_JobHeaderData\"><span >\n2026-85274</span>\n</dd>\n</div>\n<div class=\"iCIMS_JobHeaderTag\">\n<dt class=\"iCIMS_JobHeaderField\">Category</dt>\n<dd class=\"iCIMS_JobHeaderData\"><span >\nProduct &amp; Engineering</span>\n</dd>\n</div>\n</dl>\n</div>\n</div>\n</li>\n</ul></body></html>";
const EMPTY = '<html><body><ul class="container-fluid iCIMS_JobsTable"></ul></body></html>';

let mode: "ok" | "blank" = "ok";
const prev = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /jobs/login\n", { status: 200 });
  if (u === "https://careers-here.icims.com/jobs/search?ss=1&in_iframe=1&pr=0") return new Response(mode === "ok" ? PAGE0 : "<html>interstitial</html>", { status: 200 });
  if (u.startsWith("https://careers-here.icims.com/jobs/search?ss=1&in_iframe=1&pr=")) return new Response(EMPTY, { status: 200 });
  return new Response("not mocked", { status: 404 });
}) as any;

(async () => {
  const cards = parseIcimsCards(PAGE0);
  assert.equal(cards.length, 2);
  const rep = { pages: [] as any[], reportedTotal: null as number | null };
  const jobs = await new IcimsAdapter().fetchJobs({ id: "icims-careers-here", name: "HERE Technologies", type: "icims" as any, target: "careers-here", enabled: false }, { report: rep });
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].source_job_id, "careers-here-85335");
  assert.equal(jobs[0].title, "Sr Finance Manager");
  assert.equal(jobs[0].company, "HERE Technologies");
  assert.equal(jobs[0].country_code, "IN");
  assert.equal(jobs[0].apply_url, "https://careers-here.icims.com/jobs/85335/sr-finance-manager/job");
  assert.equal(jobs[1].location, "CZ-Brno; CZ-Praha 8-Karlin; PL-Krakow");
  assert.ok(jobs.every((j) => j.posted_at === null && j.salary_min === null && j.salary_text === null), "no date or pay invented");
  assert.equal(rep.reportedTotal, null);
  // A first page with no cards is a failure, never an empty board.
  mode = "blank";
  await assert.rejects(() => new IcimsAdapter().fetchJobs({ id: "x", name: "X", type: "icims" as any, target: "careers-here", enabled: false }));
  // Targets must be bare tenant slugs.
  for (const bad of ["careers-here.icims.com", "https://careers-here.icims.com", "a/b", ""]) {
    await assert.rejects(() => new IcimsAdapter().fetchJobs({ id: "x", name: "X", type: "icims" as any, target: bad, enabled: false }), `rejects ${bad}`);
  }
  globalThis.fetch = prev;
  console.log("icims adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
