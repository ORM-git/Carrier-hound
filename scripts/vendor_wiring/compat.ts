/**
 * vendor-wiring-v1 compatibility module: runs each EXISTING adapter (scripts/adapters/*.ts, not edited) against a
 * fixture response through a stubbed global fetch (unknown URLs answer 404 and are recorded; nothing leaves the
 * process), then classifies every output field and records the per-vendor verdict.
 *
 * Verdicts: covers | covers_with_glue (glue listed) | gap (owner decision needed).
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { BreezyAdapter } from '../adapters/breezy';
import { PersonioAdapter } from '../adapters/personio';
import { RecruiteeAdapter } from '../adapters/recruitee';
import { TeamtailorAdapter } from '../adapters/teamtailor';
import { honestPersonio, honestRecruitee, personioPositions, IDENTITY_KEYS, GLUE_FIELDS } from './glue';

export const CONTRACT_VERSION = 'vendor-wiring-v1';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, 'fixtures');
export const PIPELINE_KEYS = ['discovered_at', 'last_seen_at', 'verified', 'verified_at', 'is_active'];
export const INFERRED_KEYS = ['category', 'seniority', 'job_type', 'remote_scope', 'remote_eligibility'];

export type Verdict = 'covers' | 'covers_with_glue' | 'gap';
export interface VendorSpec {
  vendor: 'breezy' | 'personio' | 'recruitee' | 'teamtailor';
  docs: string[];
  docStatus: 'documented' | 'feed_not_in_reachable_docs';
  feedEndpoint: string;
  auth: string;
  ownerKeyNeeded: boolean | 'unknown';
  pagination: string;
  rateLimit: string;
  fixture: { file: string; origin: 'doc_derived' | 'adapter_interface_only'; url: string; contentType: string };
  documentedFields: string[];
  adapterReads: string[];
  verdict: Verdict;
  glue: string | null;
  verdictReason: string;
  completenessCaveat: string;
}

export const VENDORS: VendorSpec[] = [
  {
    vendor: 'recruitee',
    docs: ['https://docs.recruitee.com/reference/offers'],
    docStatus: 'documented',
    feedEndpoint: 'GET https://{company}.recruitee.com/api/offers/ (optional filters: department, tag)',
    auth: 'none described (the /offers/ operation declares an empty security list)',
    ownerKeyNeeded: false,
    pagination: 'none described: one response returns the published collection',
    rateLimit: 'none stated in the docs; the adapter path uses polite-fetch (1 req/s per registrable domain, robots.txt check)',
    fixture: { file: 'recruitee_offers.json', origin: 'doc_derived', url: 'https://acme.recruitee.com/api/offers/', contentType: 'application/json' },
    documentedFields: ['id', 'guid', 'slug', 'title', 'company_name', 'department', 'status', 'careers_url', 'careers_apply_url', 'created_at',
      'published_at', 'updated_at', 'close_at', 'description', 'requirements', 'remote', 'on_site', 'hybrid', 'locations[]', 'employment_type_code',
      'category_code', 'experience_code', 'education_code', 'min_hours', 'max_hours', 'salary{min,max,period,currency}', 'tags'],
    adapterReads: ['id', 'title', 'careers_url', 'location (top-level, not in the documented schema)', 'city (top-level, not documented)',
      'country (top-level, not documented)', 'country_code (top-level, not documented)', 'remote', 'department', 'published_at', 'description',
      'employment_type_code'],
    verdict: 'covers_with_glue',
    glue: 'glue.ts honestRecruitee',
    verdictReason: 'Endpoint, no-auth and no-pagination match the docs, but the adapter reads top-level location/city/country/country_code that the documented schema does not have (it puts them in locations[]), never reads salary{}, and fills currency USD, salary_period yearly and location Unspecified. The glue reads locations[] and salary{} and emits only stated fields.',
    completenessCaveat: 'unsampled until supplied exports exist (established fact)',
  },
  {
    vendor: 'personio',
    docs: ['https://developer.personio.de/docs/retrieving-open-job-positions', 'https://developer.personio.de/docs/integration-of-open-positions.md'],
    docStatus: 'documented',
    feedEndpoint: 'GET https://{company}.jobs.personio.de/xml (root workzag-jobs, child position); detail link https://{company}.jobs.personio.de/job/{id}',
    auth: 'none mentioned in the docs',
    ownerKeyNeeded: false,
    pagination: 'none mentioned: one XML document of current positions',
    rateLimit: 'none stated in the docs; the adapter path uses polite-fetch (1 req/s per registrable domain, robots.txt check)',
    fixture: { file: 'personio_feed.xml', origin: 'doc_derived', url: 'https://acme.jobs.personio.de/xml', contentType: 'application/xml' },
    documentedFields: ['id', 'subcompany', 'office', 'department', 'recruitingCategory', 'name', 'jobDescriptions/jobDescription{name,value}',
      'employmentType', 'seniority', 'schedule', 'yearsOfExperience', 'keywords', 'occupation', 'occupationCategory', 'createdAt'],
    adapterReads: ['id', 'name', 'office', 'department', 'recruitingCategory', 'employmentType', 'schedule', 'createdAt', 'jobDescription value'],
    verdict: 'covers_with_glue',
    glue: 'glue.ts honestPersonio',
    verdictReason: 'Endpoint, no-auth, no-pagination and elements match the docs (the adapter also tries the undocumented .jobs.personio.com host when .de is empty, which 3 of the 8 sheet companies use). The feed has no salary, yet the adapter fills currency USD and salary_period yearly; it writes location Unspecified when office is absent and derives seniority from the title although the feed states seniority. The glue emits only stated fields.',
    completenessCaveat: 'not established for Personio in this lane (no provider-proven total in the feed)',
  },
  {
    vendor: 'breezy',
    docs: ['https://developer.breezy.hr/reference/overview'],
    docStatus: 'feed_not_in_reachable_docs',
    feedEndpoint: 'adapter uses https://{company}.breezy.hr/json, which is not described in the official docs; the docs root an API at https://api.breezy.hr/v3',
    auth: 'unknown: the public /json feed is undocumented and the v3 API pages describing auth were not reachable',
    ownerKeyNeeded: 'unknown',
    pagination: 'unknown (undocumented feed)',
    rateLimit: 'unknown (undocumented feed)',
    fixture: { file: 'breezy_adapter_interface.json', origin: 'adapter_interface_only', url: 'https://acme.breezy.hr/json', contentType: 'application/json' },
    documentedFields: [],
    adapterReads: ['id', 'name', 'url', 'type{id,name}', 'location{name,city,state,country{name,code},is_remote}', 'department', 'published_at', 'updated_at', 'description'],
    verdict: 'gap',
    glue: null,
    verdictReason: 'The feed the adapter reads is not in Breezy\'s reachable official docs, so its shape cannot be authored from documentation. Owner decision: supply a real /json sample (redacted) to confirm the contract, or use the documented v3 API with an owner key. Adapter also fills USD/yearly/Unspecified defaults.',
    completenessCaveat: 'unknown',
  },
  {
    vendor: 'teamtailor',
    docs: ['https://docs.teamtailor.com/'],
    docStatus: 'feed_not_in_reachable_docs',
    feedEndpoint: 'adapter uses https://{company}.teamtailor.com/jobs.rss, not described in any reachable Teamtailor doc (docs.teamtailor.com renders only via JavaScript)',
    auth: 'unknown: the documented API pages could not be read; the RSS feed is undocumented',
    ownerKeyNeeded: 'unknown',
    pagination: 'unknown (undocumented feed)',
    rateLimit: 'unknown (undocumented feed)',
    fixture: { file: 'teamtailor_adapter_interface.rss', origin: 'adapter_interface_only', url: 'https://acme.teamtailor.com/jobs.rss', contentType: 'application/rss+xml' },
    documentedFields: [],
    adapterReads: ['title', 'link', 'guid', 'pubDate', 'tt:city', 'tt:country', 'tt:status', 'tt:department', 'tt:role', 'description'],
    verdict: 'gap',
    glue: null,
    verdictReason: 'The RSS feed the adapter reads is not in any reachable Teamtailor documentation, so its shape cannot be authored from documentation. Owner decision: supply a real jobs.rss sample (redacted) to confirm the contract, or use the documented API with an owner key. Adapter also fills USD/yearly/Unspecified defaults.',
    completenessCaveat: 'unknown',
  },
];

// ---- fetch stub ------------------------------------------------------------------------------------------------

export interface StubLog { requested: string[]; unknown: string[] }

export async function withStubbedFetch<T>(served: Record<string, { body: string; contentType: string }>, fn: () => Promise<T>): Promise<{ result: T; log: StubLog }> {
  const log: StubLog = { requested: [], unknown: [] };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = typeof input === 'string' ? input : (input as { url: string }).url;
    log.requested.push(url);
    const hit = served[url];
    if (!hit) {
      log.unknown.push(url);
      return new Response('not found', { status: 404 });
    }
    return new Response(hit.body, { status: 200, headers: { 'content-type': hit.contentType } });
  }) as typeof fetch;
  try {
    return { result: await fn(), log };
  } finally {
    globalThis.fetch = real;
  }
}

// ---- stated fields per raw item ----------------------------------------------------------------------------------

function statedKeys(spec: VendorSpec, raw: string): Array<Set<string>> {
  const body = raw;
  if (spec.vendor === 'recruitee') {
    return JSON.parse(body).offers.map((o: never) => new Set(Object.keys(honestRecruitee(o, { name: 'Acme', target: 'acme' })?.row || {})));
  }
  if (spec.vendor === 'personio') {
    return personioPositions(body).map((p) => new Set(Object.keys(honestPersonio(p, { name: 'Acme', target: 'acme' })?.row || {})));
  }
  if (spec.vendor === 'breezy') {
    return JSON.parse(body).jobs.filter((j: { id?: string; name?: string }) => j.id && j.name).map((j: Record<string, any>) => {
      const s = new Set<string>([...IDENTITY_KEYS, 'title', 'apply_url', 'source_url']); // apply_url falls back to a built URL; counted as stated only when url exists
      if (!j.url) { s.delete('apply_url'); s.delete('source_url'); }
      if (j.location?.city || j.location?.name || j.location?.country) s.add('location');
      if (j.location?.country?.code) s.add('country_code');
      if (typeof j.location?.is_remote === 'boolean') s.add('remote');
      if (j.published_at || j.updated_at) s.add('posted_at');
      if (j.description) s.add('description');
      return s;
    });
  }
  return (body.match(/<item[\s\S]*?<\/item>/gi) || []).map((it) => {
    const s = new Set<string>([...IDENTITY_KEYS, 'title', 'apply_url', 'source_url']);
    if (/<pubDate>/.test(it)) s.add('posted_at');
    if (/<tt:city>|<tt:country>/.test(it)) s.add('location');
    if (/<description>/.test(it)) s.add('description');
    return s;
  });
}

function honestRows(spec: VendorSpec, raw: string): Array<Record<string, unknown> | undefined> {
  const board = { name: 'Acme', target: 'acme' };
  if (spec.vendor === 'recruitee') return JSON.parse(raw).offers.map((o: never) => honestRecruitee(o, board)?.row);
  if (spec.vendor === 'personio') return personioPositions(raw).map((p) => honestPersonio(p, board)?.row);
  return [];
}

const ADAPTERS = { breezy: new BreezyAdapter(), personio: new PersonioAdapter(), recruitee: new RecruiteeAdapter(), teamtailor: new TeamtailorAdapter() };

export async function runAdapter(spec: VendorSpec) {
  const raw = fs.readFileSync(path.join(FIXTURES, spec.fixture.file), 'utf-8');
  const body = spec.vendor === 'breezy' ? JSON.stringify(JSON.parse(raw).jobs) : raw; // the breezy feed is a bare array
  const { result, log } = await withStubbedFetch({ [spec.fixture.url]: { body, contentType: spec.fixture.contentType } },
    () => ADAPTERS[spec.vendor].fetchJobs({ id: `${spec.vendor}-acme`, name: 'Acme', type: spec.vendor, target: 'acme', enabled: true } as never));
  const stated = statedKeys(spec, raw);
  const honest = honestRows(spec, raw); // value-level reference for the two documented feeds
  const rows = result.map((job: Record<string, unknown>, i: number) => {
    const s = stated[i] || new Set<string>();
    const ref = honest[i];
    const classes: Record<string, string> = {};
    for (const [k, v] of Object.entries(job)) {
      if (v === null || v === undefined) continue;
      if ((IDENTITY_KEYS as readonly string[]).includes(k)) classes[k] = 'identity';
      else if (PIPELINE_KEYS.includes(k)) classes[k] = 'pipeline_timestamp_or_flag';
      else if (ref && k in ref && JSON.stringify(ref[k]) !== JSON.stringify(v)) classes[k] = 'contradicts_feed';
      else if (s.has(k)) classes[k] = 'stated';
      else if (INFERRED_KEYS.includes(k) || k === 'country_code' || k === 'remote') classes[k] = 'inferred_from_text';
      else classes[k] = 'fabricated_default';
    }
    const pick = (c: string) => Object.entries(classes).filter(([, x]) => x === c).map(([k]) => `${k}=${JSON.stringify(job[k])}`);
    const dropped = ref ? Object.keys(ref).filter((k) => job[k] === null || job[k] === undefined).map((k) => `${k}=${JSON.stringify(ref[k])}`) : [];
    return { source_job_id: job.source_job_id, classes, fabricated: pick('fabricated_default'), contradicts: pick('contradicts_feed'), droppedStated: dropped };
  });
  return { rows, log };
}

export async function compatibilityReport() {
  const vendors = [];
  for (const spec of VENDORS) {
    const run = await runAdapter(spec);
    vendors.push({ ...spec, glueFields: spec.vendor in GLUE_FIELDS ? GLUE_FIELDS[spec.vendor as 'recruitee' | 'personio'] : null,
      adapterRun: { rowsEmitted: run.rows.length, requestedUrls: run.log.requested, unknownUrls: run.log.unknown, rows: run.rows } });
  }
  return { contractVersion: CONTRACT_VERSION, status: 'DRY_RUN_ONLY', evidenceBasis: 'fixture-derived; not production evidence',
    liveFetch: false, fixtureCaveat: 'every fixture is SYNTHETIC; doc_derived fixtures follow the cited documentation, adapter_interface_only fixtures follow the adapter code only',
    vendors };
}
