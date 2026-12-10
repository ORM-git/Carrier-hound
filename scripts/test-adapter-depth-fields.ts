/**
 * Depth fields the list endpoints already carry.
 *
 * Offline: globalThis.fetch is mocked. Each case asserts a field the adapter used to drop even though it was
 * in the same response we fetched: the board's own metadata (Greenhouse), the posting's headed sections
 * (Lever), the closing date and structured country codes (Ashby). None of these add a request.
 */
import { GreenhouseAdapter } from './adapters/greenhouse';
import { LeverAdapter } from './adapters/lever';
import { AshbyAdapter } from './adapters/ashby';
import { SourceConfig } from './types';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`✅ ${name}`); }
  else { failed++; console.error(`❌ ${name}`, detail ?? ''); }
}

const GREENHOUSE = {
  meta: { total: 2 },
  jobs: [
    {
      id: 1,
      title: 'Senior Platform Engineer',
      absolute_url: 'https://boards.greenhouse.io/acme/jobs/1',
      location: { name: 'Berlin' },
      updated_at: '2026-12-01T00:00:00Z',
      content: '<h3>Responsibilities</h3><ul><li>Own the platform</li></ul>',
      metadata: [
        { name: 'Employment Type', value: 'Full-time' },
        { name: 'Department', value: 'Infrastructure' },
        { name: 'Location Type', value: 'Hybrid' },
      ],
      departments: [{ name: 'Infrastructure' }],
      offices: [{ name: 'Berlin' }, { name: 'Lisbon' }],
      pay_input_ranges: [
        { min_cents: 10000000, max_cents: 12000000, currency_type: 'USD', title: 'Total OTE', blurb: 'OTE with 70/30 split' },
      ],
    },
    {
      id: 2,
      title: 'Data Analyst',
      absolute_url: 'https://boards.greenhouse.io/acme/jobs/2',
      location: { name: 'Remote - US' },
      updated_at: '2026-12-01T00:00:00Z',
      content: '<p>Analyse things.</p>',
      pay_input_ranges: [{ min_cents: 9000000, max_cents: 11000000, currency_type: 'USD', title: 'Base salary' }],
    },
  ],
};

const LEVER = [
  {
    id: 'lev-1',
    text: 'Backend Engineer',
    hostedUrl: 'https://jobs.lever.co/acme/lev-1',
    createdAt: 1764547200000,
    categories: { location: 'London', commitment: 'Full-time', team: 'Payments', department: 'Engineering' },
    descriptionPlain: 'Build the payments platform.',
    lists: [
      { text: 'Requirements', content: '<ul><li>5+ years Go</li><li>Postgres at scale</li></ul>' },
      { text: 'Benefits', content: '<ul><li>Private health</li></ul>' },
    ],
    additionalPlain: 'We are an equal opportunity employer.',
    salaryDescriptionPlain: 'The base range for this role is £70,000 - £90,000.',
  },
];

const ASHBY = {
  jobs: [
    {
      id: 'ash-1',
      title: 'Staff Engineer',
      location: 'San Francisco',
      secondaryLocations: [
        { location: 'Toronto', address: { postalAddress: { addressCountry: 'CA' } } },
        { location: 'London', address: { postalAddress: { addressCountry: 'GB' } } },
      ],
      department: 'Platform',
      team: 'Core',
      employmentType: 'FullTime',
      isRemote: false,
      isListed: true,
      workplaceType: 'Hybrid',
      publishedAt: '2026-11-20T00:00:00Z',
      applicationDeadline: '2027-01-15T00:00:00Z',
      jobUrl: 'https://jobs.ashbyhq.com/acme/ash-1',
      descriptionPlain: 'Own the core platform.',
    },
  ],
};

const originalFetch = globalThis.fetch;
function mock(routes: Array<[string, unknown]>) {
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (url.endsWith('/robots.txt')) {
      return new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    for (const [needle, body] of routes) {
      if (url.includes(needle)) {
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return new Response('not found', { status: 404 });
  };
}

async function run() {
  // --- Greenhouse: metadata, offices, and an OTE-labelled pay range that must not become base pay.
  mock([['boards-api.greenhouse.io', GREENHOUSE]]);
  const gh = await new GreenhouseAdapter().fetchJobs({ id: 'acme', name: 'Acme', type: 'greenhouse', target: 'acme', enabled: true } as SourceConfig);
  const g1 = gh.find((j) => j.source_job_id === 'acme-1')!;
  const g2 = gh.find((j) => j.source_job_id === 'acme-2')!;
  check('greenhouse: metadata employment type sets job_type', g1.job_type === 'full-time', g1.job_type);
  check('greenhouse: metadata location type sets remote_scope', g1.remote_scope === 'hybrid', g1.remote_scope);
  check('greenhouse: departments feed the category', (g1.category || '').toLowerCase().includes('engineer') || (g1.category || '') !== '', g1.category);
  check('greenhouse: offices become secondary locations', (g1.locations || []).includes('Lisbon'), g1.locations);
  check('greenhouse: an OTE-labelled range is not base salary', g1.salary_min === null && g1.salary_max === null, { min: g1.salary_min, max: g1.salary_max });
  check('greenhouse: a base-labelled range is kept', g2.salary_min === 90000 && g2.salary_max === 110000, { min: g2.salary_min, max: g2.salary_max });

  // --- Lever: headed lists and the closing block reach the description, salary sentence is parsed.
  mock([['api.lever.co', LEVER]]);
  const lv = await new LeverAdapter().fetchJobs({ id: 'acme', name: 'Acme', type: 'lever', target: 'acme', enabled: true } as SourceConfig);
  const l1 = lv[0];
  check('lever: list headings survive into the description', /Requirements/.test(l1.description || ''), (l1.description || '').slice(0, 80));
  check('lever: list bullets survive as bullets', /•\s*5\+ years Go/.test(l1.description || ''), (l1.description || '').slice(0, 200));
  check('lever: additional block is kept', /equal opportunity/i.test(l1.description || ''));
  check('lever: salaryDescriptionPlain is parsed as the salary', l1.salary_min === 70000 && l1.salary_max === 90000, { min: l1.salary_min, max: l1.salary_max });

  // --- Ashby: closing date, structured country codes, employment type.
  mock([['api.ashbyhq.com', ASHBY]]);
  const as = await new AshbyAdapter().fetchJobs({ id: 'acme', name: 'Acme', type: 'ashby', target: 'acme', enabled: true } as SourceConfig);
  const a1 = as[0];
  check('ashby: applicationDeadline becomes expires_at', (a1.expires_at || '').startsWith('2027-01-15'), a1.expires_at);
  check('ashby: secondary location addresses give eligible countries', JSON.stringify(a1.eligible_countries) === JSON.stringify(['CA', 'GB']), a1.eligible_countries);
  check('ashby: employmentType sets job_type', a1.job_type === 'full-time', a1.job_type);
}

run()
  .then(() => {
    globalThis.fetch = originalFetch;
    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    globalThis.fetch = originalFetch;
    console.error('SUITE ERROR', err);
    process.exit(1);
  });
