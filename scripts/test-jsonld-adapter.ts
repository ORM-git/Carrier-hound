/**
 * Offline test for the JSON-LD JobPosting adapter. Fixtures are synthetic. Run: npx tsx scripts/test-jsonld-adapter.ts
 */
import assert from "assert";
import { JsonLdAdapter, collectJobPostings, extractJsonLdBlocks } from "./adapters/jsonld";

const future = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
const past = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
const J = (o: any) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const jp = (extra: any) => ({ "@type": "JobPosting", title: "Backend Engineer", description: "<p>Build things</p>", datePosted: "2026-12-01", ...extra });

const PAGES: Record<string, string> = {
  "https://acme.example/careers": "<html><head>" + J({ "@context": "https://schema.org", "@graph": [{ "@type": "Organization", name: "Acme" }, jp({ url: "https://acme.example/careers/be-1", identifier: { "@type": "PropertyValue", value: "BE-1" }, jobLocation: { address: { addressLocality: "Pune", addressRegion: "MH", addressCountry: "IN" } } })] }) + J(jp({ title: "Data Analyst", url: "https://evil.example/apply", validThrough: future })) + J(jp({ title: "Old Role", validThrough: past })) + J(jp({ title: "Backend Engineer", url: "https://acme.example/careers/be-1", identifier: "BE-1" })) + "<script type=\"application/ld+json\">{ broken json</script></head><body></body></html>",
  "https://emp.example/careers": "<html><head>" + J(jp({ title: "Copywriter", employmentType: ["PART_TIME"], jobLocation: { address: { addressLocality: "Full-time · Mumbai", addressCountry: "IN" } } })) + J(jp({ title: "Planner", employmentType: ["FULL_TIME", "PART_TIME"], jobLocation: { address: { addressLocality: "Full-timeville", addressCountry: "US" } } })) + "</head></html>",
  "https://nojobs.example/careers": "<html><head>" + J({ "@type": "Organization", name: "X" }) + "</head></html>",
  "https://plain.example/careers": "plain text, not html",
};
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /private/\n", { status: 200 });
  if (PAGES[u] !== undefined) return new Response(PAGES[u], { status: 200, headers: { "content-type": "text/html" } });
  return new Response("not mocked", { status: 404 });
}) as any;
const src = (name: string, target: string) => ({ id: "x", name, type: "jsonld" as any, target, enabled: false });

(async () => {
  const blocks = extractJsonLdBlocks(PAGES["https://acme.example/careers"]);
  assert.strictEqual(blocks.length, 4, "the broken block is skipped, 4 valid blocks remain");
  assert.strictEqual(collectJobPostings(blocks).length, 4, "graph and top-level postings are both found");

  const jobs = await new JsonLdAdapter().fetchJobs(src("Acme", "acme.example/careers"));
  assert.strictEqual(jobs.length, 2, "expired posting dropped, duplicate (same identifier) collapsed");
  const be = jobs.find((j) => j.title === "Backend Engineer")!;
  assert.strictEqual(be.location, "Pune, MH, IN");
  assert.strictEqual(be.apply_url, "https://acme.example/careers/be-1");
  assert.strictEqual(be.posted_at && be.posted_at.slice(0, 10), "2026-12-01");
  assert.strictEqual(be.salary_min, null);
  assert.strictEqual(be.company, "Acme");
  const da = jobs.find((j) => j.title === "Data Analyst")!;
  assert.strictEqual(da.apply_url, "https://acme.example/careers", "off-host apply url falls back to the careers page");
  assert.strictEqual(new Set(jobs.map((j) => j.source_job_id)).size, 2, "stable distinct ids");

  const emp = await new JsonLdAdapter().fetchJobs(src("E", "emp.example/careers"));
  assert.strictEqual(emp.find((j) => j.title === "Copywriter")!.location, "Mumbai, IN", "employment-type prefix is dropped from the locality");
  assert.strictEqual(emp.find((j) => j.title === "Planner")!.location, "Full-timeville, US", "a real place that starts like the prefix is untouched");
  assert.strictEqual(emp.find((j) => j.title === "Copywriter")!.job_type, "part-time");
  assert.strictEqual(emp.find((j) => j.title === "Planner")!.job_type, null, "conflicting schedules do not produce a badge");
  await assert.rejects(() => new JsonLdAdapter().fetchJobs(src("N", "nojobs.example/careers")), /no JobPosting/, "no postings must throw, never return []");
  await assert.rejects(() => new JsonLdAdapter().fetchJobs(src("P", "plain.example/careers")), /not an HTML page/);
  for (const bad of ["https://acme.example/careers", "acme.example/careers?x=1", "localhost", "acme.example:8080/x"]) {
    await assert.rejects(() => new JsonLdAdapter().fetchJobs(src("B", bad)), /bad target/, `bad target ${bad}`);
  }
  console.log("jsonld adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
