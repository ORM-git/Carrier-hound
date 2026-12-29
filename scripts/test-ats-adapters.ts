/**
 * scripts/test-ats-adapters.ts
 *
 * Unit tests for ATS adapters (Workable, SmartRecruiters, Recruitee, Breezy, Teamtailor, Personio)
 * and dedupe/merge candidate engine.
 *
 * Rules:
 * - Offline unit test (strictly mocked network via globalThis.fetch).
 * - Tests normalized job schema, field mapping, remote/country detection, and apply URLs.
 * - Tests dedupeCandidates and mergeAndDedupeCandidates with case/whitespace/malformed handling.
 * - Negative control verifies non-zero exit when invalid conditions or assertions fail.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { WorkableAdapter } from './adapters/workable';
import { SmartRecruitersAdapter } from './adapters/smartrecruiters';
import { RecruiteeAdapter } from './adapters/recruitee';
import { BreezyAdapter, breezySalaryColumns } from './adapters/breezy';
import { TeamtailorAdapter } from './adapters/teamtailor';
import { PersonioAdapter } from './adapters/personio';
import {
  dedupeCandidates,
  mergeAndDedupeCandidates,
  extractTokenFromUrl,
  discoverFromCompanyProbing,
  runBoardDiscovery,
} from './board-discovery';
import {
  getRegistrableDomain,
  throttleDomain,
  lastRequestByDomain,
} from './utils/polite-fetch';
import { isAuthorizedAtsUrl } from './board-ingest';
import { SourceConfig } from './types';
import { GemAdapter } from './adapters/gem';
import { KekaAdapter } from './adapters/keka';
import { ZohoRecruitAdapter, clampFutureDate } from './adapters/zohorecruit';
import { JazzHRAdapter } from './adapters/jazzhr';
import { BambooHRAdapter } from './adapters/bamboohr';
import { RipplingAdapter } from './adapters/rippling';
import { LeverAdapter } from './adapters/lever';
import { EightfoldAdapter } from './adapters/eightfold';
import { OracleCloudAdapter } from './adapters/oracle';
import { PaylocityAdapter, parsePaylocityDetail } from './adapters/paylocity';
import { PinpointAdapter } from './adapters/pinpoint';

const isNegativeControl = process.argv.includes('--negative-control');

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string, detail?: any) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`, detail !== undefined ? detail : '');
    failed++;
  }
}

// ---------------------------------------------------------------------------
// Network Mocking (Zero External Calls)
// ---------------------------------------------------------------------------
const originalFetch = globalThis.fetch;
// Request log for the adapters whose body depends on a query param (Workable details=true, Breezy
// verbose=true). The assertions below check both the request and the parsed row.
const workableRequests: string[] = [];
const breezyRequests: string[] = [];

const WORKABLE_FIXTURE = {
  jobs: [
    {
      title: 'Senior Frontend Engineer',
      shortcode: 'FE101',
      city: 'Berlin',
      country: 'Germany',
      countryCode: 'DE',
      telecommuting: true,
      type: 'full_time',
      published: '2026-01-15T10:00:00Z',
      department: 'Engineering',
      description: '<p>Frontend role details</p>',
    },
  ],
};

const SMARTRECRUITERS_FIXTURE = {
  totalFound: 1,
  content: [
    {
      id: 'sr-101',
      name: 'Backend Staff Engineer',
      location: {
        city: 'San Francisco',
        region: 'CA',
        country: 'US',
        remote: true,
      },
      typeOfEmployment: {
        id: 'permanent',
        label: 'Full-Time',
      },
      releasedDate: '2026-01-15T10:00:00Z',
      department: { label: 'Infrastructure' },
    },
  ],
};

const RECRUITEE_FIXTURE = {
  offers: [
    {
      id: 501,
      title: 'Product Designer',
      employment_type_code: 'part_time',
      city: 'London',
      country: 'United Kingdom',
      country_code: 'GB',
      remote: true,
      published_at: '2026-01-15T10:00:00Z',
      department: 'Design',
      careers_url: 'https://acme.recruitee.com/o/501',
    },
  ],
};

const BREEZY_FIXTURE = [
  {
    id: 'bz-101',
    name: 'DevOps Lead',
    url: 'https://acme.breezy.hr/p/bz-101',
    type: { id: 'full_time', name: 'Full-Time' },
    location: {
      city: 'Toronto',
      country: { name: 'Canada', code: 'CA' },
      is_remote: true,
    },
    department: 'DevOps',
    salary: '$90,000 – $135,000 / year',
    published_at: '2026-01-15T10:00:00Z',
    description: '<p>DevOps Lead description</p>',
  },
];

const TEAMTAILOR_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:tt="https://teamtailor.com/locations">
  <channel>
    <title>Acme Careers</title>
    <link>https://acme.teamtailor.com/jobs</link>
    <item>
      <title>Engineering Manager</title>
      <link>https://acme.teamtailor.com/jobs/999-engineering-manager</link>
      <guid isPermaLink="true">https://acme.teamtailor.com/jobs/999-engineering-manager</guid>
      <description><![CDATA[<p>Lead the team</p>]]></description>
      <pubDate>Wed, 15 Jan 2026 10:00:00 +0000</pubDate>
      <tt:city>Stockholm</tt:city>
      <tt:country>Sweden</tt:country>
      <tt:status>remote</tt:status>
      <tt:department>Engineering</tt:department>
    </item>
  </channel>
</rss>`;

const PERSONIO_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<workzag-jobs>
  <position>
    <id>777</id>
    <name>Data Analyst</name>
    <office>Munich</office>
    <department>Data &amp; Analytics</department>
    <employmentType>permanent</employmentType>
    <schedule>full-time</schedule>
    <createdAt>2026-01-15T10:00:00Z</createdAt>
    <jobDescriptions>
      <jobDescription>
        <name>Role</name>
        <value><![CDATA[<p>Analyze data</p>]]></value>
      </jobDescription>
    </jobDescriptions>
  </position>
</workzag-jobs>`;

function setupMockFetch() {
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;

    if (urlStr.endsWith('/robots.txt')) {
      return new Response('User-agent: *\nAllow: /\n', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    if (urlStr.includes('apply.workable.com/api/v1/widget/accounts/')) {
      workableRequests.push(urlStr);
      // The live endpoint returns the body only with details=true; this mock behaves the same way so
      // dropping the param fails the description assertion instead of silently passing on a fixture.
      const body = urlStr.includes('details=true')
        ? WORKABLE_FIXTURE
        : { jobs: WORKABLE_FIXTURE.jobs.map(({ description, ...rest }: any) => rest) };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('api.smartrecruiters.com/v1/companies/')) {
      return new Response(JSON.stringify(SMARTRECRUITERS_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('.recruitee.com/api/offers/')) {
      return new Response(JSON.stringify(RECRUITEE_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('.breezy.hr/json')) {
      breezyRequests.push(urlStr);
      // Plain /json carries no description key; only verbose=true does. Same behaviour as live.
      const body = urlStr.includes('verbose=true')
        ? BREEZY_FIXTURE
        : BREEZY_FIXTURE.map(({ description, ...rest }: any) => rest);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('.teamtailor.com/jobs.rss')) {
      return new Response(TEAMTAILOR_FIXTURE, {
        status: 200,
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      });
    }

    if (urlStr.includes('.jobs.personio.de/xml') || urlStr.includes('.jobs.personio.com/xml')) {
      return new Response(PERSONIO_FIXTURE, {
        status: 200,
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      });
    }

    if (urlStr.includes('index.commoncrawl.org/collinfo.json')) {
      return new Response(JSON.stringify([{ id: 'CC-MAIN-2026-43' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('index.commoncrawl.org/')) {
      return new Response('{"url":"https://boards.greenhouse.io/mockcompany"}\n', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    if (urlStr.includes('raw.githubusercontent.com')) {
      if (urlStr.endsWith('.csv')) {
        return new Response('token,name\nmockslug,MockCompany\n', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      return new Response(JSON.stringify(['mockslug']), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Row 176: an unmocked URL used to be answered with a 404, which reads exactly like a live 404 from the vendor -
    // the suite went red on #2892 with "eightfold position endpoint 404" and nobody could tell whether the network
    // had been reached. The fallback now names itself, so a fixture gap is a fixture gap and never looks like a
    // vendor failure. A cell that wants a 404 answers it from its own mock, above this line.
    throw new Error(`test-ats-adapters: unmocked request (this suite is offline): ${urlStr}`);
  };
}

async function runTests() {
  if (isNegativeControl) {
    // Deliberate negative control: assert bad adapter output fails
    assert(false, 'Negative control triggered intentional failure');
    process.exit(1);
  }

  console.log('\n======================================================');
  console.log('🧪 ATS ADAPTERS & MERGE/DEDUPE TEST SUITE');
  console.log('======================================================\n');

  setupMockFetch();

  // Row 176: the catch-all used to answer an unmocked URL with a 404, which is exactly what a live vendor 404 looks
  // like - the suite went red on #2892 and the red could not be told apart from the network being reached. This cell
  // is the guard: the fallback must name itself. Restore the 404 and this reds.
  {
    let named = '';
    try {
      await globalThis.fetch('https://unmocked.example/none');
    } catch (err) {
      named = String(err);
    }
    assert(/unmocked request/.test(named), 'an unmocked URL fails as an unmocked request, not as a 404 that reads like a vendor answer', named);
  }

  // ---------------------------------------------------------------------------
  // 1. Workable Adapter Test
  // ---------------------------------------------------------------------------
  console.log('1. Testing WorkableAdapter...');
  const workable = new WorkableAdapter();
  const workableSource: SourceConfig = {
    id: 'workable-invision',
    name: 'InVision',
    type: 'workable',
    target: 'invision',
    enabled: true,
  };
  const workableJobs = await workable.fetchJobs(workableSource);
  assert(workableJobs.length === 1, 'Workable returns 1 job');
  assert(workableJobs[0].source === 'workable', 'Workable source is workable');
  assert(workableJobs[0].title === 'Senior Frontend Engineer', 'Workable title parsed');
  assert(workableJobs[0].country_code === 'DE', 'Workable country code parsed');
  assert(workableJobs[0].remote === true, 'Workable telecommuting mapped to remote');
  assert(workableJobs[0].apply_url.includes('apply.workable.com'), 'Workable apply_url well-formed');
  // The widget endpoint omits the body unless details=true is asked for, and every Workable row in
  // production had no body because of it (13 Dec 2026: 45,278 active rows). Both halves are asserted:
  // the request carries the param, and the body lands on the row.
  assert(workableRequests.every((u) => u.includes('details=true')), 'Workable asks the widget endpoint for details', workableRequests);
  assert(workableJobs[0].description === 'Frontend role details', 'Workable stores the body when the endpoint sends it', workableJobs[0].description);
  // The live widget endpoint sends published_on / created_at in snake_case. Without reading them every Workable row
  // stored posted_at null, so it sorted to the bottom of the feed and never reached a reader (found 11 Dec 2026 on 64
  // live boards: 885 postings, 0 dated). This asserts the snake_case shape, so dropping that mapping fails here.
  {
    const saved = WORKABLE_FIXTURE;
    WORKABLE_FIXTURE.jobs = [{ ...(saved.jobs as any)[0], publishedOn: undefined, published: undefined, published_on: '2026-11-25', created_at: '2026-11-25' }];
    const snakeJobs = await new WorkableAdapter().fetchJobs(workableSource);
    assert(snakeJobs.length === 1, 'Workable snake_case fixture returns 1 job');
    assert(Boolean(snakeJobs[0].posted_at), 'Workable maps published_on/created_at to posted_at');
    assert(String(snakeJobs[0].posted_at).startsWith('2026-11-25'), 'Workable posted_at is the created_at date');
    WORKABLE_FIXTURE.jobs = saved.jobs;
  }
  // created_at wins when both are present: published_on is bumped by an edit or a republish (measured 15 Dec 2026:
  // 2 of 5,596 postings moved their published_on to the day of observation while created_at stayed months old), so a
  // row that carries both must be dated from created_at.
  {
    const saved = WORKABLE_FIXTURE;
    WORKABLE_FIXTURE.jobs = [{ ...(saved.jobs as any)[0], publishedOn: undefined, published: undefined, published_on: '2026-12-14', created_at: '2026-03-03' }];
    const bumped = await new WorkableAdapter().fetchJobs(workableSource);
    assert(bumped.length === 1, 'Workable bumped-published_on fixture returns 1 job');
    assert(String(bumped[0].posted_at).startsWith('2026-03-03'), 'Workable posted_at follows created_at, not a bumped published_on', bumped[0].posted_at);
    WORKABLE_FIXTURE.jobs = saved.jobs;
  }

  // ---------------------------------------------------------------------------
  // 2. SmartRecruiters Adapter Test
  // ---------------------------------------------------------------------------
  console.log('\n2. Testing SmartRecruitersAdapter...');
  const smart = new SmartRecruitersAdapter();
  const smartSource: SourceConfig = {
    id: 'smart-visa',
    name: 'Visa',
    type: 'smartrecruiters',
    target: 'visa',
    enabled: true,
  };
  const smartJobs = await smart.fetchJobs(smartSource);
  assert(smartJobs.length === 1, 'SmartRecruiters returns 1 job');
  assert(smartJobs[0].source === 'smartrecruiters', 'SmartRecruiters source is smartrecruiters');
  assert(smartJobs[0].title === 'Backend Staff Engineer', 'SmartRecruiters title parsed');
  assert(smartJobs[0].country_code === 'US', 'SmartRecruiters country code parsed');
  assert(smartJobs[0].remote === true, 'SmartRecruiters location.remote mapped to remote');
  assert(smartJobs[0].apply_url.includes('jobs.smartrecruiters.com'), 'SmartRecruiters apply_url well-formed');

  // ---------------------------------------------------------------------------
  // 3. Recruitee Adapter Test
  // ---------------------------------------------------------------------------
  console.log('\n3. Testing RecruiteeAdapter...');
  const recruitee = new RecruiteeAdapter();
  const recruiteeSource: SourceConfig = {
    id: 'recruitee-hotjar',
    name: 'Hotjar',
    type: 'recruitee',
    target: 'hotjar',
    enabled: true,
  };
  const recruiteeJobs = await recruitee.fetchJobs(recruiteeSource);
  assert(recruiteeJobs.length === 1, 'Recruitee returns 1 job');
  assert(recruiteeJobs[0].source === 'recruitee', 'Recruitee source is recruitee');
  assert(recruiteeJobs[0].title === 'Product Designer', 'Recruitee title parsed');
  assert(recruiteeJobs[0].job_type === 'part-time', 'Recruitee maps the stated part-time code');
  assert(recruiteeJobs[0].country_code === 'GB', 'Recruitee country code parsed');
  assert(recruiteeJobs[0].remote === true, 'Recruitee remote mapped');
  assert(recruiteeJobs[0].apply_url === 'https://acme.recruitee.com/o/501', 'Recruitee apply_url preserved');

  // ---------------------------------------------------------------------------
  // 4. Breezy Adapter Test
  // ---------------------------------------------------------------------------
  console.log('\n4. Testing BreezyAdapter...');
  const breezy = new BreezyAdapter();
  const breezySource: SourceConfig = {
    id: 'breezy-acme',
    name: 'Acme',
    type: 'breezy',
    target: 'acme',
    enabled: true,
  };
  const breezyJobs = await breezy.fetchJobs(breezySource);
  assert(breezyJobs.length === 1, 'Breezy returns 1 job');
  assert(breezyJobs[0].source === 'breezy', 'Breezy source is breezy');
  assert(breezyJobs[0].title === 'DevOps Lead', 'Breezy title parsed');
  assert(breezyJobs[0].country_code === 'CA', 'Breezy country code parsed');
  assert(breezyJobs[0].remote === true, 'Breezy location.is_remote mapped to remote');
  assert(breezyJobs[0].apply_url === 'https://acme.breezy.hr/p/bz-101', 'Breezy apply_url well-formed');
  // /json omits the body; /json?verbose=true includes it (verified on six live boards, 13 Dec 2026).
  // 29,828 active Breezy rows had no body because the flag was never sent.
  assert(breezyRequests.every((u) => u.includes('verbose=true')), 'Breezy asks the feed for verbose rows', breezyRequests);
  assert(breezyJobs[0].description === 'DevOps Lead description', 'Breezy stores the body when the feed sends it', breezyJobs[0].description);
  // Row 22: Breezy publishes pay as a formatted string and the adapter used to drop it.
  assert(breezyJobs[0].salary_min === 90000, 'Breezy published salary min parsed');
  assert(breezyJobs[0].salary_max === 135000, 'Breezy published salary max parsed');
  assert(breezyJobs[0].salary_period === 'yearly', 'Breezy published period parsed as stated yearly');
  assert(breezyJobs[0].salary_period_stated === true, 'Breezy published period is marked stated');
  const breezyNoPay = breezySalaryColumns(undefined, 'DevOps Lead', 'Toronto');
  assert(breezyNoPay.salary_min === null && breezyNoPay.salary_max === null, 'Breezy with no published pay stays empty');
  assert(breezyNoPay.salary_period === undefined, 'Breezy with no published pay does not assert a period');
  // The live feed sends published_date, not published_at: on 11 Dec 2026 one real board returned 2,760 jobs and every
  // one stored posted_at null, so they sorted to the bottom of the feed. This fails if that mapping is removed.
  {
    const saved = BREEZY_FIXTURE[0] as any;
    const { published_at, ...withoutAt } = saved;
    BREEZY_FIXTURE[0] = { ...withoutAt, published_date: '2026-12-06T10:48:12.128Z' } as any;
    const dated = await new BreezyAdapter().fetchJobs(breezySource);
    assert(Boolean(dated[0].posted_at), 'Breezy maps published_date to posted_at');
    assert(String(dated[0].posted_at).startsWith('2026-12-06'), 'Breezy posted_at is the published_date');
    BREEZY_FIXTURE[0] = saved;
  }
  const breezyWordsOnly = breezySalaryColumns('Competitive', 'DevOps Lead', 'Toronto');
  assert(breezyWordsOnly.salary_min === null, 'Breezy pay word with no amount is not a salary');

  // ---------------------------------------------------------------------------
  // 5. Teamtailor Adapter Test
  // ---------------------------------------------------------------------------
  console.log('\n5. Testing TeamtailorAdapter...');
  const teamtailor = new TeamtailorAdapter();
  const teamtailorSource: SourceConfig = {
    id: 'tt-acme',
    name: 'Acme',
    type: 'teamtailor',
    target: 'acme',
    enabled: true,
  };
  const ttJobs = await teamtailor.fetchJobs(teamtailorSource);
  assert(ttJobs.length === 1, 'Teamtailor returns 1 job');
  assert(ttJobs[0].source === 'teamtailor', 'Teamtailor source is teamtailor');
  assert(ttJobs[0].title === 'Engineering Manager', 'Teamtailor title parsed from RSS item');
  assert(ttJobs[0].remote === true, 'Teamtailor tt:status remote mapped to remote');
  assert(ttJobs[0].apply_url === 'https://acme.teamtailor.com/jobs/999-engineering-manager', 'Teamtailor link preserved');
  for (const tgt of ['acme.na', 'acme.na.teamtailor.com', 'ACME.teamtailor.com']) {
    const rj = await teamtailor.fetchJobs({ ...teamtailorSource, target: tgt });
    assert(rj.length === ttJobs.length, `Teamtailor accepts target form "${tgt}"`);
  }
  let ttBad = false;
  try { await teamtailor.fetchJobs({ ...teamtailorSource, target: 'evil.com/x' }); } catch { ttBad = true; }
  assert(ttBad, 'Teamtailor rejects a target that is not a slug or teamtailor host');
  {
    const prevTt = globalThis.fetch;
    let ttBody = '';
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
      if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      return new Response(ttBody, { status: 200, headers: { 'Content-Type': 'application/rss+xml' } });
    };
    try {
      ttBody = '<?xml version="1.0"?><rss version="2.0"><channel><title>Bamboo </title><link>https://bamboo.teamtailor.com/jobs</link></channel></rss>';
      const emptyJobs = await teamtailor.fetchJobs({ ...teamtailorSource, target: 'bamboo' });
      assert(Array.isArray(emptyJobs) && emptyJobs.length === 0, 'Teamtailor: valid RSS with no items is a real empty board');
      ttBody = '<html><body>Not found</body></html>';
      let htmlFail = false;
      try { await teamtailor.fetchJobs({ ...teamtailorSource, target: 'bamboo' }); } catch { htmlFail = true; }
      assert(htmlFail, 'Teamtailor: HTML body throws instead of returning 0 jobs');
    } finally {
      globalThis.fetch = prevTt;
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Personio Adapter Test
  // ---------------------------------------------------------------------------
  console.log('\n6. Testing PersonioAdapter...');
  const personio = new PersonioAdapter();
  const personioSource: SourceConfig = {
    id: 'personio-acme',
    name: 'Acme',
    type: 'personio',
    target: 'acme',
    enabled: true,
  };
  const personioJobs = await personio.fetchJobs(personioSource);
  assert(personioJobs.length === 1, 'Personio returns 1 job');
  assert(personioJobs[0].job_type === 'full-time', 'Personio reads the stated schedule');
  assert(personioJobs[0].source === 'personio', 'Personio source is personio');
  assert(personioJobs[0].title === 'Data Analyst', 'Personio title parsed from position');
  assert(personioJobs[0].location === 'Munich', 'Personio office mapped to location');
  assert(personioJobs[0].apply_url === 'https://acme.jobs.personio.de/job/777', 'Personio apply_url well-formed');

  // ---------------------------------------------------------------------------
  // 7. URL Token Extraction Across All ATS Domains
  // ---------------------------------------------------------------------------
  console.log('\n7. Testing URL Token Extraction Across All ATS Domains...');
  assert(extractTokenFromUrl('https://boards.greenhouse.io/stripe/jobs/123')?.ats === 'greenhouse', 'Greenhouse extracted');
  assert(extractTokenFromUrl('https://jobs.lever.co/spotify/456')?.ats === 'lever', 'Lever extracted');
  assert(extractTokenFromUrl('https://jobs.ashbyhq.com/openai/789')?.ats === 'ashby', 'Ashby extracted');
  assert(extractTokenFromUrl('https://apply.workable.com/invision/j/101')?.token === 'invision', 'Workable extracted');
  assert(extractTokenFromUrl('https://jobs.smartrecruiters.com/visa/202')?.token === 'visa', 'SmartRecruiters extracted');
  assert(extractTokenFromUrl('https://hotjar.recruitee.com/o/303')?.token === 'hotjar', 'Recruitee extracted');
  assert(extractTokenFromUrl('https://acme.breezy.hr/p/404')?.token === 'acme', 'Breezy extracted');
  assert(extractTokenFromUrl('https://jobs.gem.com/coupa-software-inc-ats-1/8a29-x')?.token === 'coupa-software-inc-ats-1', 'Gem extracted');
  assert(extractTokenFromUrl('https://jobs.gem.com/') === null, 'Gem root URL yields no token');
  assert(extractTokenFromUrl('https://gitlab.bamboohr.com/careers/505')?.token === 'gitlab', 'BambooHR extracted');
  assert(extractTokenFromUrl('https://polestar.teamtailor.com/jobs')?.token === 'polestar', 'Teamtailor extracted');
  assert(extractTokenFromUrl('https://acme.jobs.personio.de/job/606')?.token === 'acme', 'Personio extracted');
  assert(extractTokenFromUrl('https://join.com/companies/startup')?.token === 'startup', 'Join extracted');
  assert(extractTokenFromUrl('https://www.linkedin.com/jobs/view/123') === null, 'Forbidden domain rejected');

  // ---------------------------------------------------------------------------
  // 8. Dedupe and Merge Logic
  // ---------------------------------------------------------------------------
  console.log('\n8. Testing Dedupe & Merge Logic...');
  const inputCandidates = [
    { ats: 'greenhouse', token: 'stripe' },
    { ats: 'greenhouse', token: 'STRIPE' }, // duplicate (case)
    { ats: 'greenhouse', token: ' stripe ' }, // duplicate (whitespace)
    { ats: 'lever', token: 'stripe' }, // different ATS, valid
    { ats: 'greenhouse', token: '123' }, // invalid numeric-only, dropped
    { ats: 'greenhouse', token: 'a' }, // invalid length < 2, dropped
    { ats: 'breezy', token: 'acme' },
  ];

  const deduped = dedupeCandidates(inputCandidates);
  assert(deduped.length === 3, 'dedupeCandidates correctly filtered to 3 unique valid items');
  assert(
    deduped.some((d) => d.ats === 'greenhouse' && d.token === 'stripe'),
    'Preserved greenhouse:stripe'
  );
  assert(
    deduped.some((d) => d.ats === 'lever' && d.token === 'stripe'),
    'Preserved lever:stripe (different ATS)'
  );
  assert(
    deduped.some((d) => d.ats === 'breezy' && d.token === 'acme'),
    'Preserved breezy:acme'
  );

  const existing = [{ ats: 'greenhouse', token: 'stripe' }];
  const incoming = [
    { ats: 'greenhouse', token: 'stripe' },
    { ats: 'ashby', token: 'openai' },
  ];
  const merged = mergeAndDedupeCandidates(existing, incoming);
  assert(merged.length === 2, 'mergeAndDedupeCandidates merged without duplicates');
  assert(
    merged.some((m) => m.ats === 'ashby' && m.token === 'openai'),
    'Merged incoming ashby:openai'
  );

  // ---------------------------------------------------------------------------
  // 9. Registrable-Domain Throttle & Suffix Extraction
  // ---------------------------------------------------------------------------
  console.log('\n9. Testing Registrable-Domain Throttle & Suffix Extraction...');
  assert(getRegistrableDomain('boards-api.greenhouse.io') === 'greenhouse.io', 'Greenhouse registrable domain is greenhouse.io');
  assert(getRegistrableDomain('api.lever.co') === 'lever.co', 'Lever registrable domain is lever.co');
  assert(getRegistrableDomain('api.ashbyhq.com') === 'ashbyhq.com', 'Ashby registrable domain is ashbyhq.com');
  assert(getRegistrableDomain('apply.workable.com') === 'workable.com', 'Workable registrable domain is workable.com');
  assert(getRegistrableDomain('api.smartrecruiters.com') === 'smartrecruiters.com', 'SmartRecruiters registrable domain is smartrecruiters.com');
  assert(getRegistrableDomain('hotjar.recruitee.com') === 'recruitee.com', 'Recruitee registrable domain is recruitee.com');
  assert(getRegistrableDomain('acme.breezy.hr') === 'breezy.hr', 'Breezy registrable domain is breezy.hr');
  assert(getRegistrableDomain('acme.teamtailor.com') === 'teamtailor.com', 'Teamtailor registrable domain is teamtailor.com');
  assert(getRegistrableDomain('acme.jobs.personio.de') === 'personio.de', 'Personio .de registrable domain is personio.de');
  assert(getRegistrableDomain('acme.jobs.personio.com') === 'personio.com', 'Personio .com registrable domain is personio.com');
  assert(getRegistrableDomain('gitlab.bamboohr.com') === 'bamboohr.com', 'BambooHR registrable domain is bamboohr.com');
  assert(getRegistrableDomain('join.com') === 'join.com', 'Join registrable domain is join.com');
  assert(getRegistrableDomain('sub.join.com') === 'join.com', 'Join subdomain registrable domain is join.com');

  // Throttle shares bucket across subdomains of same registrable domain
  lastRequestByDomain.delete('breezy.hr');
  await throttleDomain('sub1.breezy.hr', 10);
  const t1 = lastRequestByDomain.get('breezy.hr');
  assert(typeof t1 === 'number' && t1 > 0, 'throttleDomain updated lastRequestByDomain for breezy.hr on sub1');
  await throttleDomain('sub2.breezy.hr', 10);
  const t2 = lastRequestByDomain.get('breezy.hr');
  assert(typeof t2 === 'number' && t2 >= t1, 'sub2.breezy.hr shares same rate-limiter bucket as sub1.breezy.hr');

  // ---------------------------------------------------------------------------
  // 10. isAuthorizedAtsUrl Security Enforcement for All 11 Hosts
  // ---------------------------------------------------------------------------
  console.log('\n10. Testing isAuthorizedAtsUrl for All 11 ATS Hosts...');
  assert(isAuthorizedAtsUrl('https://boards-api.greenhouse.io/v1/boards/stripe/jobs', 'greenhouse'), 'Authorized Greenhouse URL');
  assert(isAuthorizedAtsUrl('https://api.lever.co/v0/postings/spotify', 'lever'), 'Authorized Lever URL');
  assert(isAuthorizedAtsUrl('https://api.ashbyhq.com/posting-api/job-board/openai', 'ashby'), 'Authorized Ashby URL');
  assert(isAuthorizedAtsUrl('https://apply.workable.com/api/v1/widget/accounts/acme', 'workable'), 'Authorized Workable URL');
  assert(isAuthorizedAtsUrl('https://api.smartrecruiters.com/v1/companies/visa/postings', 'smartrecruiters'), 'Authorized SmartRecruiters URL');
  assert(isAuthorizedAtsUrl('https://acme.recruitee.com/api/offers/', 'recruitee'), 'Authorized Recruitee URL');
  assert(isAuthorizedAtsUrl('https://acme.breezy.hr/json', 'breezy'), 'Authorized Breezy URL');
  assert(isAuthorizedAtsUrl('https://acme.teamtailor.com/jobs.rss', 'teamtailor'), 'Authorized Teamtailor URL');
  assert(isAuthorizedAtsUrl('https://acme.jobs.personio.de/xml', 'personio'), 'Authorized Personio .de URL');
  assert(isAuthorizedAtsUrl('https://acme.jobs.personio.com/xml', 'personio'), 'Authorized Personio .com URL');
  assert(isAuthorizedAtsUrl('https://acme.bamboohr.com/careers/list', 'bamboohr'), 'Authorized BambooHR URL');
  assert(isAuthorizedAtsUrl('https://join.com/api/companies/startup', 'join'), 'Authorized Join URL');

  // Security rejections: non-https, domain spoofing, wrong ATS, forbidden domains
  assert(!isAuthorizedAtsUrl('http://boards-api.greenhouse.io/v1/boards/stripe/jobs', 'greenhouse'), 'Rejects non-https');
  assert(!isAuthorizedAtsUrl('https://boards-api.greenhouse.io.attacker.com/v1/boards/stripe', 'greenhouse'), 'Rejects host suffix spoofing on Greenhouse');
  assert(!isAuthorizedAtsUrl('https://acme.breezy.hr.attacker.com/json', 'breezy'), 'Rejects host suffix spoofing on Breezy');
  assert(!isAuthorizedAtsUrl('https://api.lever.co/v0/postings/spotify', 'greenhouse'), 'Rejects ATS type mismatch (Lever URL tested as Greenhouse)');
  assert(!isAuthorizedAtsUrl('https://www.linkedin.com/jobs/search', 'greenhouse'), 'Rejects forbidden scrapable domain (LinkedIn)');
  assert(!isAuthorizedAtsUrl('https://indeed.com/jobs', 'workable'), 'Rejects forbidden scrapable domain (Indeed)');
  assert(!isAuthorizedAtsUrl('https://workday.com/careers', 'smartrecruiters'), 'Rejects forbidden scrapable domain (Workday)');

  // ---------------------------------------------------------------------------
  // 11. Company Probe OFF by Default & Restricted to GH/Lever/Ashby
  // ---------------------------------------------------------------------------
  console.log('\n11. Testing Probe Flag OFF by Default & Restriction to GH/Lever/Ashby...');
  const probeCandidates = discoverFromCompanyProbing();
  const probeAtsTypes = new Set(probeCandidates.map((c) => c.ats));
  assert(probeCandidates.length > 0, 'discoverFromCompanyProbing generates probe candidates');
  assert(
    Array.from(probeAtsTypes).every((ats) => ['greenhouse', 'lever', 'ashby'].includes(ats)),
    'Probing is strictly restricted to established platforms (greenhouse, lever, ashby) only'
  );
  assert(!probeAtsTypes.has('workable' as any), 'Probing excludes workable');
  assert(!probeAtsTypes.has('breezy' as any), 'Probing excludes breezy');
  assert(!probeAtsTypes.has('bamboohr' as any), 'Probing excludes bamboohr');

  // Verify runBoardDiscovery does NOT invoke company probing when companyProbe is omitted (default false)
  const testTmpPath = path.resolve(__dirname, '../data/ats-candidates-test-tmp.json');
  const discoveryRunDefault = await runBoardDiscovery({
    sourceFilter: 'all',
    verifyLimit: 1,
    companyProbe: false,
    outputFilePath: testTmpPath,
  });
  assert(
    discoveryRunDefault.stats.candidatesFoundPerSource.company_probe === 0,
    'Company probing is OFF by default when companyProbe is false or omitted'
  );

  // Clean up temporary output file
  try {
    if (fs.existsSync(testTmpPath)) {
      fs.unlinkSync(testTmpPath);
    }
  } catch {}


  // ---------------------------------------------------------------------------
  // 12. Draft adapters: gem, keka, zoho_recruit (flag OFF, owner-gated; fixtures are SYNTHETIC from public docs,
  //     replace with one real feed sample per vendor before wiring)
  // ---------------------------------------------------------------------------
  console.log('\n12. Testing gem / keka / zoho_recruit draft adapters (offline)...');
  // Row 1: trimmed copy of a LIVE response (api.gem.com, board coupa-software-inc-ats-1, 2026-12-01). Row 2 is synthetic.
  const GEM_FIXTURE = [
    {"absolute_url": "https://jobs.gem.com/coupa-software-inc-ats-1/8a292102-f0b7-4e88-8fa5-a2fdfb027eca", "content": "<div>Coupa makes margins multiply through its community-gene", "content_plain": "Coupa makes margins multiply through its community-generated", "created_at": "2024-11-19T07:53:57.000Z", "departments": [{"child_ids": [], "id": "992a0f0542384f1ee5ef51b7cf4ae6c4", "name": "Services", "parent_id": null}], "employment_type": "full_time", "first_published_at": "2025-07-24T22:41:13.194Z", "id": "8a292102-f0b7-4e88-8fa5-a2fdfb027eca", "internal_job_id": "8a292102-f0b7-4e88-8fa5-a2fdfb027eca", "location": {"name": "Pune City, India"}, "location_type": "remote", "offices": [{"child_ids": [], "child_office_external_ids": [], "id": "04a0cf2591896de88eb1a42f391ec41c", "location": {"name": "Pune City, India"}, "name": "Pune, India", "parent_id": null, "parent_office_external_id": null}], "requisition_id": "8a292102-f0b7-4e88-8fa5-a2fdfb027eca", "title": "Sr. Associate Sourcing Consultant", "updated_at": "2025-07-24T22:41:13.194Z"},
    { id: 'g-2', title: 'No URL job' },
  ];
  const KEKA_GUID = '11111111-2222-3333-4444-555555555555';
  // Row 1 is a trimmed copy of a LIVE response (techdome.keka.com, 2026-12-01). Row 2 is synthetic (AED salary, '.' city) per public notes.
  const KEKA_FIXTURE = [
    {"id": 172234, "title": "Credit & Financial Analyst – CMA Data, Project Reports (DPR) & MSME Loans", "description": "<div><strong style=\"background-color: transparent; color: rg", "departmentIdentifier": "6b67f8ee-255a-4f64-935c-51478c7f39d1", "departmentName": "Finance", "excerpt": "Location: Indore / HyderabadExperience: 0–3 years (CA / CMA ", "jobLocations": [{"id": 24219, "name": "Hyderabad", "city": "Hyderabad", "state": "TG", "countryCode": "IN", "countryName": "India"}, {"id": 4374, "name": "Indore", "city": "Indore", "state": "MP", "countryCode": "IN", "countryName": "India"}], "jobType": 2, "experience": "0-3", "salaryRange": {"currency": "INR", "salaryPeriod": 0, "cultureInfo": "en-IN"}, "salaryRangeFormat": "", "publishedOn": "2026-11-30T13:29:14.017Z", "publishedSinceDays": 1, "skillNames": []},
    { id: 11, title: 'SRE', departmentName: 'Eng', publishedOn: '2026-11-02T08:00:00Z', description: '<p>Run it</p>', salaryRangeFormat: 'AED 4,999.00 - 5,000.00',
      jobLocations: [{ city: 'Dubai', countryName: 'UAE' }, { city: '.', name: 'Remote' }, { city: 'Dubai', countryName: 'UAE' }] },
  ];
  // Rows 1-2: trimmed copies of a LIVE response (vinfast.zohorecruit.com, 2026-12-01); row 3 is synthetic (unpublished).
  const ZOHO_ROWS = [
    {"Remote_Job": false, "Posting_Title": "Director of Global Customer Experience (Talent Pool)", "Is_Locked": false, "City": "Hanoi", "Industry": "Automotive", "Job_Description": "With respect to all your personal data shared to VinFast in the application and ", "Work_Experience": null, "Job_Type": "Full time", "Job_Opening_Name": "Director of Global Customer Experience (Talent Pool)", "State": "Ha Noi", "Country": "Vietnam", "id": "789504000037419717", "Publish": true, "Date_Opened": "2026-11-27", "Keep_on_Career_Site": false},
    {"Remote_Job": false, "Posting_Title": "Battery Leasing Service Specialist", "Is_Locked": false, "City": "Hanoi", "Industry": "Automotive", "Job_Description": "With respect to all your personal data shared to VinFast in the application and ", "Work_Experience": null, "Job_Type": "Full time", "Job_Opening_Name": "Battery Leasing Service Specialist", "State": "Ha Noi", "Country": "Vietnam", "id": "789504000024244754", "Publish": true, "Date_Opened": "2026-11-25", "Keep_on_Career_Site": false},
    { id: '100', Posting_Title: 'Hidden', Publish: false },
  ];
  const ZOHO_HTML = `<html><input type="hidden" id="jobs" value="${JSON.stringify(ZOHO_ROWS).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></html>`;
  const prevFetch = globalThis.fetch;
  let zohoMode: 'ok' | 'missing' = 'ok';
  let kekaMode: 'ok' | 'dup' = 'ok';
  let kekaPrimary: 'ok' | 'down' | 'html' = 'ok';
  const kekaCalls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u.startsWith('https://api.gem.com/job_board/v0/acme/job_posts/')) return new Response(JSON.stringify(GEM_FIXTURE), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.includes('.keka.com/careers/api/jobs/default/active')) {
      kekaCalls.push('primary');
      if (kekaPrimary === 'down') return new Response('nope', { status: 500 });
      if (kekaPrimary === 'html') return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      return new Response(JSON.stringify(kekaMode === 'dup' ? [...KEKA_FIXTURE, ...KEKA_FIXTURE] : KEKA_FIXTURE), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('.keka.com/careers/api/embedjobs/default/active/')) {
      kekaCalls.push('embed');
      const body = kekaMode === 'dup' ? [...KEKA_FIXTURE, ...KEKA_FIXTURE] : KEKA_FIXTURE;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('.zohorecruit.com/jobs/Careers')) return new Response(zohoMode === 'ok' ? ZOHO_HTML : '<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    return new Response('not mocked', { status: 404 });
  };
  try {
    const cfg = (type: any, target: string, name: string): SourceConfig => ({ id: target, name, type, target, enabled: false });
    const gem = await new GemAdapter().fetchJobs(cfg('gem', 'acme', 'Acme (Gem)'));
    assert(gem.length === 1, 'gem: drops posts without absolute_url', gem.length);
    assert(gem[0].source === 'gem' && gem[0].source_job_id === 'acme-8a292102-f0b7-4e88-8fa5-a2fdfb027eca' && gem[0].company === 'Acme', 'gem: id/source/company mapped', gem[0]);
    assert(gem[0].remote === true && gem[0].apply_url === 'https://jobs.gem.com/coupa-software-inc-ats-1/8a292102-f0b7-4e88-8fa5-a2fdfb027eca', 'gem: remote from location_type, apply_url from feed');
    assert(gem[0].location === 'Pune City, India' && gem[0].posted_at === '2025-07-24T22:41:13.194Z', 'gem: location and first_published_at from live shape', [gem[0].location, gem[0].posted_at]);
    assert(gem[0].salary_min === null && gem[0].salary_max === null && gem[0].salary_text === null, 'gem: no salary fabricated');

    const keka = await new KekaAdapter().fetchJobs(cfg('keka', `acme:${KEKA_GUID}`, 'Acme (Keka)'));
    assert(keka.length === 2 && keka[0].source_job_id === 'acme-172234' && keka[1].source_job_id === 'acme-11', 'keka: live row (numeric id) and synthetic row mapped', keka);
    assert(keka[0].location === 'Hyderabad, India; Indore, India' && keka[0].posted_at === '2026-11-30T13:29:14.017Z', 'keka: live multi-location row', [keka[0].location, keka[0].posted_at]);
    assert(keka[1].location === 'Dubai, UAE; Remote', 'keka: locations deduped, "." city falls back to place name', keka[1].location);
    assert(keka[1].apply_url === 'https://acme.keka.com/careers/jobdetails/11' && keka[0].salary_text === null, 'keka: job URL under /careers; empty salaryRangeFormat gives null');
    assert(keka[1].salary_text === 'AED 4,999.00 - 5,000.00' && keka[1].salary_min === null, 'keka: salary text only, no parsed numbers');
    const kekaNoGuid = await new KekaAdapter().fetchJobs(cfg('keka', 'acme', 'Acme (Keka)'));
    assert(kekaNoGuid.length === 2 && kekaCalls.length > 0 && kekaCalls.every((c) => c === 'primary'), 'keka: tenant-only target uses the guid-free primary feed only', kekaCalls);
    assert(kekaNoGuid.length === 2 && kekaNoGuid[0].source_job_id === 'acme-172234', 'keka: primary feed rows map the same as the embed feed');
    kekaCalls.length = 0;
    const kekaHostForm = await new KekaAdapter().fetchJobs(cfg('keka', 'acme.keka.com', 'Acme (Keka)'));
    assert(kekaHostForm.length === 2 && kekaCalls.length === 1 && kekaCalls[0] === 'primary', 'keka: ".keka.com" suffix accepted, one primary request only');
    kekaCalls.length = 0; kekaPrimary = 'down';
    const kekaFb = await new KekaAdapter().fetchJobs(cfg('keka', `acme:${KEKA_GUID}`, 'Acme (Keka)'));
    assert(kekaFb.length === 2 && kekaCalls.includes('embed'), 'keka: primary failure with a guid falls back to the embed feed', kekaCalls);
    let kekaNoFb = false; try { await new KekaAdapter().fetchJobs(cfg('keka', 'acme', 'A')); } catch { kekaNoFb = true; }
    assert(kekaNoFb, 'keka: primary failure without a guid throws instead of returning an empty board');
    kekaPrimary = 'html';
    let kekaHtml = false; try { await new KekaAdapter().fetchJobs(cfg('keka', 'acme', 'A')); } catch { kekaHtml = true; }
    assert(kekaHtml, 'keka: non-JSON primary response throws');
    kekaPrimary = 'ok';
    let kekaBad = false; try { await new KekaAdapter().fetchJobs(cfg('keka', 'ac me', 'A')); } catch { kekaBad = true; }
    assert(kekaBad, 'keka: invalid tenant is rejected');
    kekaMode = 'dup'; kekaPrimary = 'ok';
    let kekaDup = false; try { await new KekaAdapter().fetchJobs(cfg('keka', `acme:${KEKA_GUID}`, 'A')); } catch { kekaDup = true; }
    assert(kekaDup, 'keka: duplicate job id fails the run');

    const zoho = await new ZohoRecruitAdapter().fetchJobs(cfg('zoho_recruit', 'acme', 'Acme (Zoho Recruit)'));
    assert(zoho.length === 2 && zoho[0].source_job_id === 'acme-789504000037419717', 'zoho_recruit: unpublished rows skipped', zoho);
    assert(zoho[0].apply_url === 'https://acme.zohorecruit.com/jobs/Careers/789504000037419717/director-of-global-customer-experience-talent-pool' && zoho[0].location === 'Hanoi, Ha Noi, Vietnam' && zoho[0].posted_at !== null, 'zoho_recruit: URL and location built');
    // A date-only field ahead of the clock is a placeholder, not a posting time (row 848a1c7a, 2026-12-30).
    // Computed, not written down (29 Dec 2026). This read `clampFutureDate('2026-12-30T00:00:00.000Z', nowIso)`.
    // The clamp only fires more than 24 hours ahead of the fetch, so from 2026-12-29T00:00Z that literal sat inside
    // the tolerance, the adapter correctly declined to clamp it, and the cell went red with the code working.
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.parse(nowIso) + 48 * 60 * 60 * 1000).toISOString();
    const atTolerance = new Date(Date.parse(nowIso) + 24 * 60 * 60 * 1000).toISOString();
    assert(clampFutureDate(futureIso, nowIso) === nowIso, 'zoho_recruit: a future Date_Opened is replaced by first seen');
    assert(clampFutureDate(atTolerance, nowIso) === atTolerance, 'zoho_recruit: exactly 24 hours ahead is inside the tolerance, not a placeholder');
    assert(clampFutureDate('2026-11-27T00:00:00.000Z', nowIso) === '2026-11-27T00:00:00.000Z', 'zoho_recruit: a past midnight date is untouched');
    zohoMode = 'missing';
    let zohoFail = false; try { await new ZohoRecruitAdapter().fetchJobs(cfg('zoho_recruit', 'acme', 'A')); } catch { zohoFail = true; }
    assert(zohoFail, 'zoho_recruit: missing jobs input fails the run instead of returning an empty board');
  } finally {
    globalThis.fetch = prevFetch;
  }

  // ---------------------------------------------------------------------------
  // 15. JazzHR draft adapter (flag OFF). Job 1 is a trimmed copy of a LIVE feed (app.jazz.co/feeds/export/jobs/pura, 2026-12-01);
  //     the Closed job is SYNTHETIC.
  // ---------------------------------------------------------------------------
  console.log('\n15. Testing JazzHR adapter (offline)...');
  const JAZZ_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<jobs>
	<publisher>JazzHR</publisher>
	<company><![CDATA[Pura]]></company>
	<job>
			<id><![CDATA[job_20261124213833_2JZCQECQL5RE0CTQ]]></id>
			<internalcode><![CDATA[]]></internalcode>
			<status><![CDATA[Open]]></status>
			<title><![CDATA[Business Systems Administrator]]></title>
			<department><![CDATA[]]></department>
			<url><![CDATA[https://pura.applytojob.com/apply/EiMZBgaEMt/Business-Systems-Administrator]]></url>
			<city><![CDATA[Pleasant Grove]]></city>
			<state><![CDATA[UT]]></state>
			<country><![CDATA[United States]]></country>
			<postalcode><![CDATA[]]></postalcode>
			<description><![CDATA[<p>Business Systems Administrator</p><p>User Tracking &amp; Engagement &#183; Full Time</p>]]></description>
			<type><![CDATA[Full Time]]></type>
			<experience><![CDATA[Experienced]]></experience>
			</job>
	<job><id><![CDATA[job_syn_closed]]></id><status><![CDATA[Closed]]></status><title><![CDATA[Closed role]]></title><url><![CDATA[https://pura.applytojob.com/apply/x/Closed]]></url></job>
</jobs>`;
  const prevFetch15 = globalThis.fetch;
  let jazzMode: 'ok' | 'html' = 'ok';
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /cb\n', { status: 200 });
    if (u === 'https://app.jazz.co/feeds/export/jobs/pura') return new Response(jazzMode === 'ok' ? JAZZ_FIXTURE : '<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/xml' } });
    return new Response('not mocked', { status: 404 });
  };
  try {
    const rep15 = { pages: [] as any[], reportedTotal: null as number | null };
    const jz = await new JazzHRAdapter().fetchJobs({ id: 'pura', name: 'Pura (JazzHR)', type: 'jazzhr' as any, target: 'pura', enabled: false }, { report: rep15 });
    assert(jz.length === 1, 'jazzhr: closed job skipped, open job kept', jz.length);
    assert(jz[0].source_job_id === 'pura-job_20261124213833_2JZCQECQL5RE0CTQ' && jz[0].company === 'Pura', 'jazzhr: id and company mapped');
    assert(jz[0].location === 'Pleasant Grove, UT, United States' && jz[0].country_code === 'US', 'jazzhr: location from city/state/country', [jz[0].location, jz[0].country_code]);
    assert(jz[0].apply_url === 'https://pura.applytojob.com/apply/EiMZBgaEMt/Business-Systems-Administrator', 'jazzhr: apply_url from feed');
    assert(jz[0].job_type === 'full-time', 'jazzhr: job_type from <type>', jz[0].job_type);
    assert(jz[0].posted_at === null && jz[0].salary_min === null && jz[0].salary_text === null, 'jazzhr: no date or pay invented');
    assert(typeof jz[0].description === 'string' && (jz[0].description as string).includes('User Tracking & Engagement'), 'jazzhr: HTML entities decoded in description', jz[0].description);
    assert(rep15.pages.length === 1 && rep15.reportedTotal === null, 'jazzhr: report has one page and no invented total', rep15);
    jazzMode = 'html';
    let bad = false; try { await new JazzHRAdapter().fetchJobs({ id: 'pura', name: 'Pura', type: 'jazzhr' as any, target: 'pura', enabled: false }); } catch { bad = true; }
    assert(bad, 'jazzhr: non-feed response fails the run instead of returning an empty board');
  } finally {
    globalThis.fetch = prevFetch15;
  }
  // 13. BambooHR adapter validated against the REAL /careers/list row shape
  //     (shape from public write-ups: meta.totalCount; rows carry id, jobOpeningName, departmentLabel,
  //      employmentStatusLabel, location{city,state}, atsLocation{...}, isRemote, locationType; NO description, NO date, NO pay).
  //     Fixture is a hand-built copy of that shape, replace with one captured live board before enabling.
  // ---------------------------------------------------------------------------
  console.log('\n13. Testing BambooHR adapter on the real list-row shape (offline)...');
  // Rows 1-2: LIVE copy (californiaclosets.bamboohr.com, 2026-12-01; meta.totalCount there was 8, trimmed to 2 rows + total kept as 3 below). Row 3 is synthetic (part-time, remote, internship wording).
  const BAMBOOHR_FIXTURE = {
    meta: { totalCount: 3 },
    result: [
      {"id": "27", "jobOpeningName": "Cabinet Installer - Nashville", "departmentId": "18584", "departmentLabel": "Operations", "employmentStatusLabel": "Full-Time", "employmentType": null, "location": {"city": "Nashville", "state": "Tennessee"}, "atsLocation": {"country": null, "state": null, "province": null, "city": null}, "isRemote": null, "locationType": "0"},
      {"id": "32", "jobOpeningName": "Sales & Design Consultant - Huntsville", "departmentId": "18578", "departmentLabel": "Sales", "employmentStatusLabel": "Full-Time", "employmentType": null, "location": {"city": null, "state": null}, "atsLocation": {"country": "United States", "state": "Alabama", "province": null, "city": "Huntsville"}, "isRemote": null, "locationType": "1"},
      { id: '38', jobOpeningName: 'Intern, Marketing', departmentLabel: 'Marketing', employmentStatusLabel: 'Part-Time', employmentType: null,
        location: { city: 'Pune', state: 'MH' }, atsLocation: null, isRemote: true, locationType: '0' },
    ],
  };
  const prevFetch13 = globalThis.fetch;
  const bambooDetailCalls: string[] = [];
  const BAMBOO_BODY = '<p>' + 'The installer measures, cuts and fits cabinetry on site, working from drawings and coordinating with the build team. '.repeat(4) + '</p>';
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u === 'https://acme.bamboohr.com/careers/list') return new Response(JSON.stringify(BAMBOOHR_FIXTURE), { status: 200, headers: { 'Content-Type': 'application/json' } });
    // The detail endpoint is the only place a BambooHR body exists (verified live 13 Dec 2026:
    // result.jobOpening.description, HTML). Job 27 carries one; 32 and 38 answer without a body.
    if (u.startsWith('https://acme.bamboohr.com/careers/') && u.endsWith('/detail')) {
      bambooDetailCalls.push(u);
      const id = u.split('/careers/')[1].split('/')[0];
      const jobOpening: any = { id };
      // datePosted is on the detail only; /careers/list has no date field at all (live 13 Dec 2026).
      if (id === '27') { jobOpening.description = BAMBOO_BODY; jobOpening.datePosted = '2026-01-07'; }
      if (id === '32') jobOpening.datePosted = 'not-a-date';
      return new Response(JSON.stringify({ meta: {}, result: { jobOpening } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not mocked', { status: 404 });
  };
  try {
    const report = { pages: [] as any[], reportedTotal: null as number | null };
    const bj = await new BambooHRAdapter().fetchJobs({ id: 'acme', name: 'Acme (BambooHR)', type: 'bamboohr', target: 'acme', enabled: false }, { report });
    assert(bj.length === 3, 'bamboohr: 3 rows mapped', bj.length);
    assert(bj[0].location === 'Nashville, Tennessee', 'bamboohr: display location used when atsLocation is empty', bj[0].location);
    assert(bj[1].location === 'Huntsville, Alabama, United States', 'bamboohr: atsLocation used when location is empty', bj[1].location);
    assert(bj[2].remote === true && bj[0].remote === false, 'bamboohr: remote from isRemote (null is not remote)');
    // Row 3 states Part-Time but its title says "Intern, Marketing", and a title that says Intern outranks a stated
    // employment type: internship is a specialization sources routinely contradict, not a peer of the other types.
    // That is the owner's decision (12 Dec 2026, the backfill that moved 1,242 intern-titled rows to internship), so
    // this row is internship by that rule, not a regression in the employmentStatusLabel mapping - row 1 still maps
    // Full-Time to full-time through the same field.
    assert(bj[0].job_type === 'full-time' && bj[2].job_type === 'internship', 'bamboohr: job_type from employmentStatusLabel, title wins for an intern title', [bj[0].job_type, bj[2].job_type]);
    assert(bj[0].apply_url === 'https://acme.bamboohr.com/careers/27' && bj[0].source_job_id === 'acme-27', 'bamboohr: apply_url and id built from slug + id');
    // The list has no description; the body comes from one detail request per new posting.
    assert(bambooDetailCalls.length === 3, 'bamboohr: one detail request per new posting', bambooDetailCalls);
    assert(Boolean(bj[0].description) && bj[0].description!.startsWith('The installer measures'), 'bamboohr: body from /careers/{id}/detail', bj[0].description?.slice(0, 40));
    assert(!bj[1].description && !bj[2].description, 'bamboohr: a detail without a body leaves the row empty, nothing invented');
    // The list carries no date, so posted_at can only come from the detail's datePosted; an unparseable
    // value stays null rather than becoming an Invalid Date.
    assert(bj[0].posted_at === '2026-01-07T00:00:00.000Z', 'bamboohr: posted_at from the detail datePosted', bj[0].posted_at);
    assert(!bj[1].posted_at && !bj[2].posted_at, 'bamboohr: no detail date means no posted_at, nothing invented', [bj[1].posted_at, bj[2].posted_at]);
    assert(report.reportedTotal === 3 && report.pages.length === 1 && report.pages[0].jobsReturned === 3, 'bamboohr: fetch report carries provider totalCount', report);

    // Reuse and backlog: a usable stored body is never refetched. A stored row WITHOUT a usable body is now
    // fetched in this pass when the budget allows (23 Dec 2026) - leaving it to the backfill alone left 16% of
    // active rows with no body and no queue. The budget, not a ban, is what keeps the request count bounded.
    bambooDetailCalls.length = 0;
    const known = new Map<string, any>([
      ['acme-27', { description: BAMBOO_BODY }],
      ['acme-32', { description: 'Short list snippet only.' }],
      ['acme-38', { description: null }],
    ]);
    const reused = await new BambooHRAdapter().fetchJobs(
      { id: 'acme', name: 'Acme (BambooHR)', type: 'bamboohr', target: 'acme', enabled: false },
      { report: { pages: [], reportedTotal: null }, knownJobs: known }
    );
    assert(
      bambooDetailCalls.length === 2 && bambooDetailCalls.every((u) => /careers\/(32|38)\/detail/.test(u)),
      'bamboohr: a usable stored body is reused, a stored row without one is fetched',
      bambooDetailCalls
    );
    assert(reused.every((j) => !j.description), 'bamboohr: a reused row does not rewrite its stored body');
    // A board larger than the per-board cap fetches up to the cap and defers the rest instead of dying.
    bambooDetailCalls.length = 0;
    const capped = new BambooHRAdapter();
    capped.maxDetailFetchesPerBoard = 2;
    const cappedJobs = await capped.fetchJobs(
      { id: 'acme', name: 'Acme (BambooHR)', type: 'bamboohr', target: 'acme', enabled: false },
      { report: { pages: [], reportedTotal: null } }
    );
    assert(bambooDetailCalls.length === 2 && cappedJobs.length === 3, 'bamboohr: per-board detail cap bounds the requests', bambooDetailCalls.length);
  } finally {
    globalThis.fetch = prevFetch13;
  }


  // ---------------------------------------------------------------------------
  // 13b. Paylocity: the list page carries an EMPTY Description field; the body is server-rendered
  //      into /recruiting/jobs/Details/{JobId} (verified live 13 Dec 2026 on JobId 4223041).
  // ---------------------------------------------------------------------------
  console.log('\n13b. Testing Paylocity detail fetch (offline)...');
  const PAYLOCITY_LIST = `<script>window.pageData = ${JSON.stringify({
    Jobs: [
      { JobId: 4223041, JobTitle: 'Mold Maintenance Technician', LocationName: 'Freeman Boatworks', PublishedDate: '2026-12-10T03:22:21-06:00', Description: '', IsInternal: false, IsRemote: false },
      { JobId: 4223042, JobTitle: 'Internal Only', LocationName: 'Freeman Boatworks', IsInternal: true, Description: '' },
    ],
  })};</script>`;
  const PAYLOCITY_DETAIL = `<div class="job-preview-details">
      <div class="job-listing-header">Description</div>
      <div><p>${'Repair molds, laminate fiberglass and finish tooling gel surfaces to spec. '.repeat(6)}</p></div>
                </div>
    <div class="preview-bottom-apply-btn"><a href="/Recruiting/jobs/Apply/4223041">Apply</a></div>`;
  const prevFetch13b = globalThis.fetch;
  const paylocityDetailCalls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u.startsWith('https://recruiting.paylocity.com/recruiting/jobs/All/')) return new Response(PAYLOCITY_LIST, { status: 200, headers: { 'Content-Type': 'text/html' } });
    if (u.startsWith('https://recruiting.paylocity.com/recruiting/jobs/Details/')) {
      paylocityDetailCalls.push(u);
      return new Response(PAYLOCITY_DETAIL, { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return new Response('not mocked', { status: 404 });
  };
  try {
    const pj = await new PaylocityAdapter().fetchJobs({ id: 'pl', name: 'Freeman Boatworks', type: 'paylocity' as any, target: '4eea2d71-4ff9-4661-9109-3a55473ca9f0', enabled: false });
    assert(pj.length === 1, 'paylocity: internal postings are dropped', pj.length);
    assert(paylocityDetailCalls.length === 1, 'paylocity: one detail request per new posting', paylocityDetailCalls);
    assert((pj[0].description || '').startsWith('Repair molds, laminate fiberglass'), 'paylocity: body parsed from the detail page', pj[0].description?.slice(0, 40));
    paylocityDetailCalls.length = 0;
    const pKnown = new Map<string, any>([['4eea2d71-4ff9-4661-9109-3a55473ca9f0-4223041', { description: pj[0].description }]]);
    const pReused = await new PaylocityAdapter().fetchJobs(
      { id: 'pl', name: 'Freeman Boatworks', type: 'paylocity' as any, target: '4eea2d71-4ff9-4661-9109-3a55473ca9f0', enabled: false },
      { knownJobs: pKnown }
    );
    assert(paylocityDetailCalls.length === 0 && pReused.length === 1, 'paylocity: a stored body skips the detail request', paylocityDetailCalls);
    assert(parsePaylocityDetail('<html>no section</html>') === null, 'paylocity: a page without the section is null, not empty text');
  } finally {
    globalThis.fetch = prevFetch13b;
  }


  // ---------------------------------------------------------------------------
  // 14. Rippling draft adapter (flag OFF). Rows 1-3 of PAGE0 are copied from a live response
  //     (ats.rippling.com/api/v2/board/rippling/jobs, 2026-12-01); REMOTE/HYBRID rows are SYNTHETIC.
  // ---------------------------------------------------------------------------
  console.log('\n14. Testing Rippling adapter: per-location rows merged by id, pagination, report (offline)...');
  const RP_LOC = (name: string, cc: string, wt: string) => ({ name, country: 'United States', countryCode: cc, state: 'x', stateCode: 'x', city: name, workplaceType: wt });
  const RP_PAGE0 = {
    items: [
      { id: '84d388b6-7656-434c-8862-0312eb6b97ac', name: 'Business Operations Manager', url: 'https://ats.rippling.com/rippling/jobs/84d388b6-7656-434c-8862-0312eb6b97ac', department: { name: 'Bizops', displayName: 'Bizops' }, locations: [RP_LOC('New York, NY', 'US', 'ON_SITE')], language: 'en-US' },
      { id: '84d388b6-7656-434c-8862-0312eb6b97ac', name: 'Business Operations Manager', url: 'https://ats.rippling.com/rippling/jobs/84d388b6-7656-434c-8862-0312eb6b97ac', department: { name: 'Bizops', displayName: 'Bizops' }, locations: [RP_LOC('San Francisco, CA', 'US', 'ON_SITE')], language: 'en-US' },
      { id: '748c244b-11a7-4e62-b1fe-53f24f87713b', name: 'Principal Technical Program Manager', url: 'https://ats.rippling.com/rippling/jobs/748c244b-11a7-4e62-b1fe-53f24f87713b', department: { name: 'Bizops', displayName: 'Bizops' }, locations: [RP_LOC('San Francisco, CA', 'US', 'ON_SITE')], language: 'en-US' },
    ],
    page: 0, pageSize: 100, totalItems: 4, totalPages: 2,
  };
  const RP_PAGE1 = {
    items: [{ id: 'syn-remote-1', name: 'Remote Support Engineer', department: { name: 'Support' }, locations: [RP_LOC('Remote', 'US', 'REMOTE')] }],
    page: 1, pageSize: 100, totalItems: 4, totalPages: 2,
  };
  const prevFetch14 = globalThis.fetch;
  const rpCalls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u.startsWith('https://ats.rippling.com/api/v2/board/rippling/jobs')) {
      rpCalls.push(u);
      const page = new URL(u).searchParams.get('page');
      return new Response(JSON.stringify(page === '0' ? RP_PAGE0 : RP_PAGE1), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not mocked', { status: 404 });
  };
  try {
    const rep = { pages: [] as any[], reportedTotal: null as number | null };
    const rj = await new RipplingAdapter().fetchJobs({ id: 'rippling', name: 'Rippling (Rippling)', type: 'rippling' as any, target: 'rippling', enabled: false }, { report: rep });
    assert(rpCalls.length === 2, 'rippling: walks pages 0 and 1 using totalPages', rpCalls);
    assert(rj.length === 3, 'rippling: 4 per-location rows merge into 3 distinct jobs', rj.length);
    const bizops = rj.find((j) => j.source_job_id.endsWith('84d388b6-7656-434c-8862-0312eb6b97ac'));
    assert(!!bizops && bizops.location === 'New York, NY; San Francisco, CA', 'rippling: locations of one job joined', bizops?.location);
    assert(bizops?.country_code === 'US' && bizops?.remote === false && bizops?.remote_scope === 'onsite', 'rippling: country from countryCode, onsite from workplaceType');
    const rem = rj.find((j) => j.source_job_id === 'rippling-syn-remote-1');
    assert(rem?.remote === true && rem?.remote_scope === 'remote', 'rippling: REMOTE workplaceType marks remote');
    assert(rj.every((j) => j.description === null && j.posted_at === null && j.salary_min === null), 'rippling: no description/date/pay invented');
    assert(rep.pages.length === 2 && rep.reportedTotal === 4, 'rippling: report has both pages and provider totalItems (rows)', rep);
  } finally {
    globalThis.fetch = prevFetch14;
  }


  // ---------------------------------------------------------------------------
  // 16. Eightfold + Oracle Cloud draft adapters (flag OFF). Rows are trimmed copies of LIVE responses (2026-12-01):
  //     nvidia.eightfold.ai /api/pcsx/search and jpmc.fa.oraclecloud.com recruitingCEJobRequisitions.
  // ---------------------------------------------------------------------------
  console.log('\n16. Testing Eightfold / Oracle draft adapters (offline)...');
  const EF_ROWS = [{"id": 893397008492, "displayJobId": "JR2022775", "name": "Software Engineer - SONiC Verification", "locations": ["Israel, Raanana"], "standardizedLocations": ["Ra'anana, Center District, IL"], "postedTs": 1796083200, "solrScore": null, "stars": 0, "department": "Engineer, Sys SW", "creationTs": 1785801600, "isHot": 0, "workLocationOption": "onsite", "locationFlexibility": null, "atsJobId": "JR2022775", "positionUrl": "/careers/job/893397008492"}, {"id": 893399035108, "displayJobId": "JR2030716", "name": "Package Design Methodology Engineer", "locations": ["Taiwan, Hsinchu"], "standardizedLocations": ["Hsinchu, Hsinchu City, TW"], "postedTs": 1796083200, "solrScore": null, "stars": 0, "department": "Engineer, Phys Design", "creationTs": 1795564800, "isHot": 0, "workLocationOption": "onsite", "locationFlexibility": null, "atsJobId": "JR2030716", "positionUrl": "/careers/job/893399035108"}, {"id": 893399035091, "displayJobId": "JR2030784", "name": "Senior Packaging Technical Engineer - Hardware", "locations": ["India, Bengaluru"], "standardizedLocations": ["Bengaluru, KA, IN"], "postedTs": 1796083200, "solrScore": null, "stars": 0, "department": "Engineer, Sys Design", "creationTs": 1795651200, "isHot": 0, "workLocationOption": "onsite", "locationFlexibility": null, "atsJobId": "JR2030784", "positionUrl": "/careers/job/893399035091"}];
  const OR_ROWS = [{"Id": "210630654", "Title": "Asset Management - Java Developer, Operations Technology - Associate/Vice President", "PostedDate": "2026-12-01", "PostingEndDate": null, "Language": "US", "PrimaryLocationCountry": "CN", "GeographyId": 300000020278183, "HotJobFlag": false, "WorkplaceTypeCode": null, "JobFamily": "Software Engineering", "JobFunction": "Technology", "WorkerType": null, "ContractType": null, "ManagerLevel": null, "JobSchedule": null, "JobShift": null, "JobType": null, "StudyLevel": null, "DomesticTravelRequired": null, "InternationalTravelRequired": null, "WorkDurationYears": null, "WorkDurationMonths": null, "WorkHours": null, "WorkDays": null, "LegalEmployer": null, "BusinessUnit": null, "Department": null, "Organization": null, "BusinessUnitId": 300000086610172, "LegalEmployerId": 300004412748477, "OrganizationId": 300000522236866, "MediaThumbURL": null, "ShortDescriptionStr": "Seeking a Developer with extensive experience and understanding of the asset man", "PrimaryLocation": "Shanghai, China", "Distance": 1796083200000.0, "TrendingFlag": false, "BeFirstToApplyFlag": false, "Relevancy": 9, "WorkplaceType": "", "ExternalQualificationsStr": null, "ExternalResponsibilitiesStr": null, "secondaryLocations": []}, {"Id": "210738307", "Title": "Cyber Engineering, Blockchain Software Engineer III", "PostedDate": "2026-12-01", "PostingEndDate": null, "Language": "US", "PrimaryLocationCountry": "SG", "GeographyId": 300000020333146, "HotJobFlag": false, "WorkplaceTypeCode": null, "JobFamily": "Software Engineering", "JobFunction": "Technology", "WorkerType": null, "ContractType": null, "ManagerLevel": null, "JobSchedule": null, "JobShift": null, "JobType": null, "StudyLevel": null, "DomesticTravelRequired": null, "InternationalTravelRequired": null, "WorkDurationYears": null, "WorkDurationMonths": null, "WorkHours": null, "WorkDays": null, "LegalEmployer": null, "BusinessUnit": null, "Department": null, "Organization": null, "BusinessUnitId": 300000086610244, "LegalEmployerId": 300000086599541, "OrganizationId": 300000164858808, "MediaThumbURL": null, "ShortDescriptionStr": "Design and deliver market-leading technology products in a secure and scalable w", "PrimaryLocation": "Singapore, Singapore", "Distance": 1796083200000.0, "TrendingFlag": false, "BeFirstToApplyFlag": false, "Relevancy": 9, "WorkplaceType": "", "ExternalQualificationsStr": null, "ExternalResponsibilitiesStr": null, "secondaryLocations": []}];
  const prevFetch16 = globalThis.fetch;
  const efStarts: string[] = [];
  const oracleDetailCalls: string[] = [];
  let oracleExpand = true;
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    const json = (b: any) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u.startsWith('https://nvidia.eightfold.ai/api/pcsx/search')) {
      const start = Number(new URL(u).searchParams.get('start'));
      efStarts.push(String(start));
      return json({ status: 200, error: { message: '', body: '' }, data: { positions: EF_ROWS.slice(start, start + 2), count: EF_ROWS.length } });
    }
    if (u.startsWith('https://nope.eightfold.ai/')) return new Response('<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    if (u.startsWith('https://jpmc.fa.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/')) {
      oracleDetailCalls.push(u);
      const id = u.split('recruitingCEJobRequisitionDetails/')[1].split('?')[0];
      return json({
        Id: id,
        ExternalDescriptionStr: '<p>' + 'Own and deliver the platform work end to end across the trading stack. '.repeat(6) + '</p>',
        ExternalQualificationsStr: '<p>Five years of experience with distributed systems.</p>',
        ExternalResponsibilitiesStr: null,
      });
    }
    if (u.startsWith('https://jpmc.fa.oraclecloud.com/hcmRestApi/')) {
      return json({ items: [{ TotalJobsCount: OR_ROWS.length, requisitionList: oracleExpand ? OR_ROWS : [] }], hasMore: false });
    }
    return new Response('not mocked', { status: 404 });
  };
  try {
    const efRep = { pages: [] as any[], reportedTotal: null as number | null };
    const ef = await new EightfoldAdapter().fetchJobs({ id: 'nv', name: 'NVIDIA (Eightfold)', type: 'eightfold' as any, target: 'nvidia.eightfold.ai:nvidia.com', enabled: false }, { report: efRep });
    assert(ef.length === 3 && efRep.pages.length === 2 && efRep.reportedTotal === 3, 'eightfold: pages until count reached, report has provider count', [ef.length, efRep]);
    assert(ef[0].source_job_id === 'nvidia-893397008492' && ef[0].apply_url === 'https://nvidia.eightfold.ai/careers/job/893397008492', 'eightfold: id and apply_url built from host + positionUrl');
    assert(ef[0].posted_at === '2026-12-01T00:00:00.000Z' && ef[0].remote === false, 'eightfold: postedTs seconds converted, onsite not remote', [ef[0].posted_at, ef[0].remote]);
    assert(ef[0].description === null && ef[0].salary_min === null, 'eightfold: no description or pay invented');
    let efBad = false; try { await new EightfoldAdapter().fetchJobs({ id: 'x', name: 'X', type: 'eightfold' as any, target: 'nope.eightfold.ai:nope.com', enabled: false }); } catch { efBad = true; }
    assert(efBad, 'eightfold: HTML/non-JSON answer fails the run instead of returning an empty board');
    let efTarget = false; try { await new EightfoldAdapter().fetchJobs({ id: 'x', name: 'X', type: 'eightfold' as any, target: 'nvidia', enabled: false }); } catch { efTarget = true; }
    assert(efTarget, 'eightfold: target without host:domain rejected');

    const orRep = { pages: [] as any[], reportedTotal: null as number | null };
    const orj = await new OracleCloudAdapter().fetchJobs({ id: 'jp', name: 'JPMC (Oracle)', type: 'oracle' as any, target: 'jpmc.fa.oraclecloud.com:CX_1001', enabled: false }, { report: orRep });
    assert(orj.length === 2 && orRep.reportedTotal === 2, 'oracle: requisitions mapped, report has TotalJobsCount', [orj.length, orRep]);
    assert(orj[0].apply_url === 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/210630654' && orj[0].country_code === 'CN', 'oracle: apply_url and ISO country from feed', [orj[0].apply_url, orj[0].country_code]);
    assert(orj[0].posted_at === '2026-12-01T00:00:00.000Z' && orj[0].location === 'Shanghai, China', 'oracle: PostedDate and PrimaryLocation mapped');
    // The requisition list carries only a ~129-char ShortDescriptionStr. The body is one request per
    // requisition; a stored row whose body is a snippet is backlog for the backfill, never refetched here.
    assert(oracleDetailCalls.length === 2, 'oracle: one detail request per new requisition', oracleDetailCalls);
    assert((orj[0].description || '').length > 400 && (orj[0].description || '').startsWith('Own and deliver the platform'), 'oracle: body comes from the detail endpoint, not the list snippet', orj[0].description?.slice(0, 40));
    assert((orj[0].description || '').includes('Five years of experience'), 'oracle: qualifications are kept with the body');
    oracleDetailCalls.length = 0;
    const orKnown = new Map<string, any>([
      ['jpmc-cx_1001-210630654', { description: (orj[0].description as string) }],
      ['jpmc-cx_1001-210738307', { description: OR_ROWS[1].ShortDescriptionStr }],
    ]);
    const orReused = await new OracleCloudAdapter().fetchJobs(
      { id: 'jp', name: 'JPMC (Oracle)', type: 'oracle' as any, target: 'jpmc.fa.oraclecloud.com:CX_1001', enabled: false },
      { report: { pages: [], reportedTotal: null }, knownJobs: orKnown }
    );
    // A usable stored body is served from storage. A stored snippet is not a body, so since 23 Dec 2026 it is
    // fetched in this pass when the budget allows - the old ban is what left 16% of active rows with no body and
    // no queue. One detail request, for the snippet row, and none for the row that already had a body.
    assert(oracleDetailCalls.length === 1 && oracleDetailCalls[0].includes('210738307'), 'oracle: a usable stored body is reused, a stored snippet is fetched', oracleDetailCalls);
    assert(orReused.length === 2, 'oracle: reuse path still returns every requisition');
    const orSnippetRow: any = orReused.find((j: any) => String(j.apply_url || '').includes('210738307'));
    assert((orSnippetRow?.description || '').length > 400, 'oracle: the stored-snippet row comes back with the detail body, not the list snippet', orSnippetRow?.description?.slice(0, 40));
    // The design review's ordering (23 Dec): a refresh row is marked, kept in the map, and fetched - but LAST, behind a
    // stored row with no usable body. Dropped from the map instead, it sorted as a new posting and took the budget
    // ahead of rows with no body at all.
    oracleDetailCalls.length = 0;
    const orRefresh = new Map<string, any>([
      ['jpmc-cx_1001-210630654', { description: (orj[0].description as string), refresh: true }],
      ['jpmc-cx_1001-210738307', { description: OR_ROWS[1].ShortDescriptionStr }],
    ]);
    const orOrdered = await new OracleCloudAdapter().fetchJobs(
      { id: 'jp', name: 'JPMC (Oracle)', type: 'oracle' as any, target: 'jpmc.fa.oraclecloud.com:CX_1001', enabled: false },
      { report: { pages: [], reportedTotal: null }, knownJobs: orRefresh }
    );
    assert(oracleDetailCalls.length === 2, 'oracle: the stored stub and the marked refresh are both fetched', oracleDetailCalls);
    assert(
      oracleDetailCalls[0].includes('210738307') && oracleDetailCalls[1].includes('210630654'),
      'oracle: the row with no usable body is fetched before the marked refresh',
      oracleDetailCalls
    );
    const orRefreshedRow: any = orOrdered.find((j: any) => String(j.apply_url || '').includes('210630654'));
    assert((orRefreshedRow?.description || '').length > 400, 'oracle: a marked refresh row is re-read and its stored body replaced', orRefreshedRow?.description?.slice(0, 40));
    oracleDetailCalls.length = 0;
    oracleExpand = false;
    let orEmpty = false; try { await new OracleCloudAdapter().fetchJobs({ id: 'jp', name: 'J', type: 'oracle' as any, target: 'jpmc.fa.oraclecloud.com:CX_1001', enabled: false }); } catch { orEmpty = true; }
    assert(orEmpty, 'oracle: empty requisitionList with TotalJobsCount > 0 fails the run (missing expand must not look like 0 jobs)');
  } finally {
    globalThis.fetch = prevFetch16;
  }


  // ---------------------------------------------------------------------------
  // 15. Pinpoint draft adapter (flag OFF). Row 1 is copied from a live response
  //     (cfra.pinpointhq.com/postings.json, 2026-12-01, description trimmed); rows 2-3 are SYNTHETIC.
  // ---------------------------------------------------------------------------
  console.log('\n15. Testing Pinpoint adapter: workplace type, stated pay only, shape errors (offline)...');
  const PP_ROWS = [
    {"id": "604981", "title": "Client Success Manager, Partnerships", "url": "https://cfra.pinpointhq.com/en/postings/edd7c236-01f7-44b2-bba7-4c9675eaa918", "path": "/en/postings/edd7c236-01f7-44b2-bba7-4c9675eaa918", "description": "<div><!--block-->The <strong>Client Success Manager, Partnerships </strong>supports our network of distribution partners within the financial services sector, including resellers, data vendors, and platform providers. Rather than working with direct end clients, you will manage a portfolio of smalle", "employment_type": "full_time", "employment_type_text": "Full Time", "workplace_type": "remote", "compensation": "$55,000 - $70,000 / year", "compensation_minimum": 55000.0, "compensation_maximum": 70000.0, "compensation_currency": "USD", "compensation_frequency": "year", "compensation_visible": true, "job": {"id": "604311", "requisition_id": "PIN-0262", "department": {"id": "13250", "name": "Account Management"}, "division": null, "structure_custom_group_one": null}, "location": {"id": "7035", "city": "", "name": "Remote US", "postal_code": "", "province": "", "street_address": ""}},
    { id: 'syn-hybrid-1', title: 'Hybrid Analyst', url: 'https://acme.pinpointhq.com/en/postings/syn-hybrid-1', description: '<p>x</p>', employment_type: 'full_time', employment_type_text: 'Full Time', workplace_type: 'hybrid', compensation_visible: false, compensation_minimum: 1, compensation_maximum: 2, compensation_currency: 'USD', compensation_frequency: 'year', job: { department: { name: 'Data' } }, location: { name: 'Pune', city: 'Pune', province: null } },
    { id: 'syn-onsite-1', title: 'Site Engineer', path: '/en/postings/syn-onsite-1', employment_type_text: 'Full Time', workplace_type: 'onsite', compensation_visible: false, location: { name: 'Berlin', city: 'Berlin', province: null } },
  ];
  const prevFetch17 = globalThis.fetch;
  let ppBody: any = { data: PP_ROWS };
  let ppStatus = 200;
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u === 'https://acme.pinpointhq.com/postings.json') {
      return new Response(typeof ppBody === 'string' ? ppBody : JSON.stringify(ppBody), { status: ppStatus, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not mocked', { status: 404 });
  };
  try {
    const ppSrc = { id: 'acme', name: 'Acme (Pinpoint)', type: 'pinpoint' as any, target: 'acme', enabled: false };
    const rep = { pages: [] as any[], reportedTotal: null as number | null };
    const pj = await new PinpointAdapter().fetchJobs(ppSrc, { report: rep });
    assert(pj.length === 3, 'pinpoint: 3 postings normalized', pj.length);
    assert(pj[0].remote === true && pj[0].remote_scope === 'remote', 'pinpoint: live row workplace_type remote');
    assert(pj[0].salary_min === 55000 && pj[0].salary_max === 70000 && pj[0].currency === 'USD' && pj[0].salary_period === 'yearly', 'pinpoint: stated pay kept when compensation_visible is true', pj[0]);
    assert(pj[1].remote_scope === 'hybrid' && pj[1].remote === false, 'pinpoint: hybrid is not remote');
    assert(pj[1].salary_min === null && pj[1].salary_max === null && pj[1].salary_text === null, 'pinpoint: pay ignored when compensation_visible is false');
    assert(pj[2].apply_url === 'https://acme.pinpointhq.com/en/postings/syn-onsite-1' && pj[2].remote_scope === 'onsite', 'pinpoint: apply_url built from path, onsite');
    assert(pj.every((j) => j.posted_at === null), 'pinpoint: no posted date invented');
    assert(rep.pages.length === 1 && rep.pages[0].jobsReturned === 3 && rep.reportedTotal === null, 'pinpoint: report has returned count and no invented total', rep);
    ppBody = '<html>not json</html>';
    let ppFail = false;
    try { await new PinpointAdapter().fetchJobs(ppSrc); } catch { ppFail = true; }
    assert(ppFail, 'pinpoint: non-JSON response throws instead of returning an empty board');
    ppBody = { error: 'x' };
    ppFail = false;
    try { await new PinpointAdapter().fetchJobs(ppSrc); } catch { ppFail = true; }
    assert(ppFail, 'pinpoint: missing data array throws instead of returning an empty board');
  } finally {
    globalThis.fetch = prevFetch17;
  }

  // ---------------------------------------------------------------------------
  // 14e. Per-board page ceiling. A flat 50-page cap (5,000 rows at 100 per page) handed back boards over
  //      5,000 postings silently short: measured live 15 Dec 2026, smartrecruiters AccorHotel reports 5,554
  //      and Bosch Group 5,097, and both came back as exactly 5,000 with no error recorded anywhere. Pages
  //      now derive from the provider's own total where one exists, the absolute ceiling is a safety net,
  //      and reaching it is recorded as an ERROR page so a truncated board never looks complete.
  // ---------------------------------------------------------------------------
  console.log('\n14e. Testing the per-board page ceiling (offline)...');
  {
    const { evaluateBoardCompleteness } = await import('../src/lib/ingestion/fetchEvidence');
    const prevFetch14e = globalThis.fetch;

    // (a) smartrecruiters: totalFound above the ceiling. Pages derive from totalFound, the ceiling stops the
    //     run, and the truncation is recorded with the provider's own total.
    let srCalls = 0;
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
      if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
      if (u.startsWith('https://api.smartrecruiters.com/v1/companies/bigboard/postings')) {
        srCalls++;
        const offset = Number(new URL(u).searchParams.get('offset') || '0');
        const content = Array.from({ length: 100 }, (_, i) => ({ id: `sr-${offset + i}`, name: `Job ${offset + i}` }));
        return new Response(JSON.stringify({ offset, limit: 100, totalFound: 1000, content }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('not mocked', { status: 404 });
    };
    try {
      const srBig = new SmartRecruitersAdapter();
      srBig.pageCeiling = 3;
      srBig.maxDetailFetchesPerBoard = 0;
      const ctx: any = { timeoutMs: 600_000 };
      const jobs = await srBig.fetchJobs({ id: 'bigboard', name: 'Big (SmartRecruiters)', type: 'smartrecruiters' as any, target: 'bigboard', enabled: false }, ctx);
      assert(jobs.length === 300 && srCalls === 3, 'smartrecruiters: the ceiling bounds the run at 3 pages, not 11', [jobs.length, srCalls]);
      assert(!!ctx.report, 'smartrecruiters: a truncated board still publishes a fetch report', ctx.report);
      const last = ctx.report.pages[ctx.report.pages.length - 1];
      assert(last.status === 'error' && last.index === 3, 'smartrecruiters: the ceiling is recorded as an error page', last);
      assert(ctx.report.reportedTotal === 1000, 'smartrecruiters: the provider total rides with the truncation', ctx.report.reportedTotal);
      const truncated = evaluateBoardCompleteness({ pages: ctx.report.pages, reportedTotal: ctx.report.reportedTotal, mappedJobs: jobs.length });
      assert(truncated.complete === false && truncated.reason === 'page_error', 'smartrecruiters: a truncated board is never complete', truncated);

      // (b) The same adapter under the ceiling still certifies completeness: the fix must not cost the boards
      //     that were already fine their evidence.
      let srCalls2 = 0;
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
        if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
        if (u.startsWith('https://api.smartrecruiters.com/v1/companies/smallboard/postings')) {
          srCalls2++;
          const offset = Number(new URL(u).searchParams.get('offset') || '0');
          const n = offset === 200 ? 50 : 100;
          const content = Array.from({ length: n }, (_, i) => ({ id: `sm-${offset + i}`, name: `Job ${offset + i}` }));
          return new Response(JSON.stringify({ offset, limit: 100, totalFound: 250, content }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('not mocked', { status: 404 });
      };
      const srSmall = new SmartRecruitersAdapter();
      srSmall.pageCeiling = 3;
      srSmall.maxDetailFetchesPerBoard = 0;
      const ctx2: any = { timeoutMs: 600_000 };
      const smallJobs = await srSmall.fetchJobs({ id: 'smallboard', name: 'Small (SmartRecruiters)', type: 'smartrecruiters' as any, target: 'smallboard', enabled: false }, ctx2);
      assert(smallJobs.length === 250 && srCalls2 === 3, 'smartrecruiters: a 250-posting board is walked in full under the ceiling', [smallJobs.length, srCalls2]);
      assert(ctx2.report && !ctx2.report.pages.some((p: any) => p.status !== 'ok'), 'smartrecruiters: no error page when the board fits', ctx2.report);
      const whole = evaluateBoardCompleteness({ pages: ctx2.report.pages, reportedTotal: ctx2.report.reportedTotal, mappedJobs: smallJobs.length });
      assert(whole.complete === true, 'smartrecruiters: a complete board still certifies complete', whole);

      // (c) lever: no provider total exists, so a full page at the ceiling is the truncation signal.
      let leverCalls = 0;
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
        if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
        if (u.startsWith('https://api.lever.co/v0/postings/')) {
          leverCalls++;
          const params = new URL(u).searchParams;
          const skip = Number(params.get('skip') || '0');
          const limit = Number(params.get('limit') || '100');
          const page = Array.from({ length: limit }, (_, i) => ({ id: `lev-${skip + i}`, text: `Job ${skip + i}`, hostedUrl: `https://jobs.lever.co/acme/lev-${skip + i}` }));
          return new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('not mocked', { status: 404 });
      };
      const lev = new LeverAdapter();
      lev.pageCeiling = 3;
      const levCtx: any = {};
      const levJobs = await lev.fetchJobs({ id: 'acme', name: 'Acme (Lever)', type: 'lever' as any, target: 'acme', enabled: false }, levCtx);
      assert(levJobs.length === 3000 && leverCalls >= 3, 'lever: the ceiling bounds the walk at 3 full pages of the page size it asks for', [levJobs.length, leverCalls]);
      assert(!!levCtx.report && levCtx.report.pages[levCtx.report.pages.length - 1].status === 'error', 'lever: a board stopped at the ceiling is recorded as an error page', levCtx.report);
      const levVerdict = evaluateBoardCompleteness({ pages: levCtx.report.pages, reportedTotal: levCtx.report.reportedTotal, mappedJobs: levJobs.length });
      assert(levVerdict.complete === false && levVerdict.reason === 'page_error', 'lever: a truncated board is never complete', levVerdict);

      // (c2) lever: the page size is what decides whether a real board fits the per-source budget. `lever:tsmg` lists
      // 4,688 postings, measured live on 28 Dec 2026; at the old limit of 100 that is 47 paced pages and the board
      // never finished inside the 60s timeout, which is why every fire recorded a page-0 error and nothing else.
      const TSMG_TOTAL = 4688;
      let tsmgCalls = 0;
      const tsmgSkips: number[] = [];
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
        if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
        if (u.startsWith('https://api.lever.co/v0/postings/')) {
          tsmgCalls++;
          const params = new URL(u).searchParams;
          const skip = Number(params.get('skip') || '0');
          const limit = Number(params.get('limit') || '100');
          tsmgSkips.push(skip);
          const n = Math.max(0, Math.min(limit, TSMG_TOTAL - skip));
          const page = Array.from({ length: n }, (_, i) => ({ id: `tsmg-${skip + i}`, text: `Job ${skip + i}`, hostedUrl: `https://jobs.lever.co/tsmg/tsmg-${skip + i}` }));
          return new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('not mocked', { status: 404 });
      };
      const tsmg = new LeverAdapter();
      const tsmgCtx: any = {};
      const tsmgJobs = await tsmg.fetchJobs({ id: 'tsmg', name: 'TSMG (Lever)', type: 'lever' as any, target: 'tsmg', enabled: false }, tsmgCtx);
      assert(tsmgJobs.length === TSMG_TOTAL, 'lever: a 4,688-posting board is walked in full', tsmgJobs.length);
      assert(tsmgCalls === 5, 'lever: and in 5 requests, not 47, so it fits the per-source budget', { tsmgCalls, tsmgSkips });
      assert(tsmgSkips.join(',') === '0,1000,2000,3000,4000', 'lever: paging steps by the page size it asks for', tsmgSkips);
      // The adapter publishes its page log only when the CEILING stopped the walk, so a full read of a big board
      // records no page evidence at all and the ingest falls back to one aggregate page with no total. That is why a
      // 4,688-posting board that reads perfectly still records `total_unknown` and stays shielded from expiry, which is
      // the conservative outcome and also the reason the timed-out fires had nothing in them but a page-0 error.
      assert(tsmgCtx.report === undefined, 'lever: a full read publishes no page evidence, only the ceiling path does', tsmgCtx.report);
      const tsmgVerdict = evaluateBoardCompleteness({ pages: [{ index: 0, status: 'ok', httpStatus: null, jobsReturned: tsmgJobs.length }], reportedTotal: null, mappedJobs: tsmgJobs.length });
      assert(tsmgVerdict.complete === false && tsmgVerdict.reason === 'total_unknown', 'lever: no provider total, so the read still never certifies complete', tsmgVerdict);

      // (d) rippling: totalPages names a board bigger than the ceiling, and the run stops as soon as it knows.
      let rpCalls = 0;
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
        if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
        if (u.startsWith('https://ats.rippling.com/api/v2/board/')) {
          rpCalls++;
          const items = Array.from({ length: 100 }, (_, i) => ({ id: `rp-${i}`, name: `Job ${i}`, locations: [{ name: 'Remote', countryCode: 'US', workplaceType: 'REMOTE' }] }));
          return new Response(JSON.stringify({ items, page: 0, pageSize: 100, totalItems: 1000, totalPages: 10 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response('not mocked', { status: 404 });
      };
      const rip = new RipplingAdapter();
      rip.pageCeiling = 3;
      rip.maxDetailFetchesPerBoard = 0;
      const ripCtx: any = {};
      await rip.fetchJobs({ id: 'rip', name: 'Rip (Rippling)', type: 'rippling' as any, target: 'rip', enabled: false }, ripCtx);
      assert(rpCalls === 1, 'rippling: stops on the page it learns the board is too big, instead of walking to the ceiling', rpCalls);
      assert(!!ripCtx.report && ripCtx.report.pages.some((p: any) => p.status === 'error'), 'rippling: an over-ceiling board is recorded as an error page', ripCtx.report);
      assert(ripCtx.report.reportedTotal === 1000, 'rippling: the provider totalItems rides with the truncation', ripCtx.report.reportedTotal);
    } finally {
      globalThis.fetch = prevFetch14e;
    }
  }

  // Restore fetch before running subprocess
  globalThis.fetch = originalFetch;

  // ---------------------------------------------------------------------------
  // 12. Negative Control Subprocess Verification
  // ---------------------------------------------------------------------------
  console.log('\n12. Running negative control subprocess to verify non-zero exit on assertion failures...');
  // ---------------------------------------------------------------------------
  // Ashby: what the response LISTED vs what the adapter returned (23 Dec). Ingest used to pass the same number in both
  // slots, so "every job mapped" was true by construction and a listed posting dropped for a missing title or link still
  // recorded a complete read.
  // ---------------------------------------------------------------------------
  console.log('\nAshby: the fetched count is what the response listed, not what the adapter returned...');
  const { buildSourceRunEvidence } = await import('../src/lib/ingestion/sourceRunEvidence');
  const prevFetchAshby = globalThis.fetch;
  let ashbyBody: any = { jobs: [] };
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as any).url;
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (u.startsWith('https://api.ashbyhq.com/posting-api/job-board/')) {
      return new Response(JSON.stringify(ashbyBody), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not mocked', { status: 404 });
  };
  try {
    const { AshbyAdapter } = await import('./adapters/ashby');
    const listed = (id: string, over: any = {}) => ({ id, title: 'Engineer ' + id, jobUrl: 'https://jobs.ashbyhq.com/acme/' + id, isListed: true, ...over });
    const run = async (jobs: any[]) => {
      ashbyBody = { jobs };
      const report: any = { pages: [], reportedTotal: null };
      const rows = await new AshbyAdapter().fetchJobs({ id: 'acme', name: 'Acme (Ashby)', type: 'ashby' as any, target: 'acme', enabled: false }, { report } as any);
      const fetched = report.pages.length ? report.pages.reduce((n: number, p: any) => n + (p.jobsReturned || 0), 0) : rows.length;
      const evidence = buildSourceRunEvidence({
        source: 'ashby', board: 'acme', startedAt: '2026-12-23T00:00:00.000Z', finishedAt: '2026-12-23T00:00:10.000Z',
        outcome: { ok: true, fetched, mapped: rows.length }, report: report as any,
      } as any);
      return { rows, report, evidence, fetched };
    };

    // A clean board: everything listed is returned.
    const clean = await run([listed('a'), listed('b'), listed('c')]);
    assert(clean.rows.length === 3 && clean.fetched === 3, 'ashby: a clean board lists and returns the same three', [clean.rows.length, clean.fetched]);
    assert(clean.evidence.completeness.complete === true, 'ashby: a clean board is a complete read', clean.evidence.completeness);

    // One listed posting with no title or link: dropped by the adapter, and the read must not call itself complete.
    const dropped = await run([listed('a'), listed('b'), { id: 'c', title: '', isListed: true }, listed('d')]);
    assert(dropped.rows.length === 3 && dropped.fetched === 4, 'ashby: a dropped listed posting is still counted as fetched', [dropped.rows.length, dropped.fetched]);
    assert(dropped.evidence.completeness.complete === false, 'ashby: dropping a listed posting is not a complete read', dropped.evidence.completeness);
    assert(dropped.evidence.mappedJobs === 3 && dropped.evidence.completeness.reason === 'total_mismatch', 'ashby: the evidence says which numbers disagreed', [dropped.evidence.mappedJobs, dropped.evidence.completeness]);

    // An unlisted posting is not a gap: the board does not list it, so it is not part of what was fetched.
    const unlisted = await run([listed('a'), listed('b'), listed('c'), { id: 'u', title: 'Hidden', jobUrl: 'https://jobs.ashbyhq.com/acme/u', isListed: false }]);
    assert(unlisted.rows.length === 3 && unlisted.fetched === 3, 'ashby: an unlisted posting is not counted as fetched', [unlisted.rows.length, unlisted.fetched]);
    assert(unlisted.report.unlistedRows === 1, 'ashby: the unlisted count is reported, not silently dropped', unlisted.report.unlistedRows);
    assert(unlisted.evidence.completeness.complete === true, 'ashby: an unlisted posting does not make the read incomplete', unlisted.evidence.completeness);
  } finally {
    globalThis.fetch = prevFetchAshby;
  }

  const negResult = spawnSync('npx', ['tsx', 'scripts/test-ats-adapters.ts', '--negative-control'], {
    encoding: 'utf-8',
    shell: true,
  });
  assert(
    negResult.status !== 0,
    `Negative control subprocess exited non-zero as expected (code ${negResult.status})`
  );

  console.log('\n======================================================');
  console.log(`📊 ADAPTER SUITE RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('======================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal Test Runner Failure:', err);
  process.exit(1);
});
