import { describe, expect, it, vi } from 'vitest';
import { AshbyAdapter } from '../../../../scripts/adapters/ashby';
import { employmentTypeCode, observedEmploymentType, sourceEmploymentType } from '../../../../scripts/utils/sourceEmploymentType';
import { jobTypeOrClause, matchesJobTypeFilter } from '../jobFilters';
import { matchesPostgrestOr } from './postgrestLogicTree';
import { formatJobType } from '../formatJobType';

describe('a title that says Intern outranks a stated employment type', () => {
  // 1,242 active rows carried the wrong job_type on 12 Dec 2026 because the source's stated type won and the
  // title was never read. Internship is a specialization sources routinely contradict, not a peer of full-time.
  it('recovers an intern title that the source typed as Full Time', () => {
    expect(sourceEmploymentType('Intern Validation Engineer', 'Full Time')).toBe('internship');
    expect(sourceEmploymentType('Data Science Internship - 6 months', 'Full Time')).toBe('internship');
  });
  it('does not turn Internal or International into an internship', () => {
    expect(sourceEmploymentType('Internal Audit Manager', undefined)).toBe('job');
    expect(sourceEmploymentType('International Sales Lead', 'Full Time')).toBe('full-time');
  });
  it('still lets a stated type decide when the title says nothing', () => {
    expect(sourceEmploymentType('Software Engineer', 'Contract')).toBe('contract');
  });
});

describe('structured ingestion values through existing employment filters and formatter', () => {
  const rows = [
    ['Full Time', 'full-time', 'Full-time'],
    ['Part time', 'part-time', 'Part-time'],
    ['Contractor', 'contract', 'Contract'],
    ['Intern', 'internship', 'Internship'],
    ['full-time or contract', 'other', null],
    ['unknown', 'other', null],
    [undefined, 'job', null],
  ] as const;
  for (const [raw, stored, label] of rows) {
    it(`stored and formatted value for ${String(raw)}`, () => {
      const actual = sourceEmploymentType('Engineer', raw);
      expect(actual).toBe(stored);
      expect(formatJobType(actual)).toBe(label);
    });
  }
  // Full-time admits the rows that state no type ('job'), and nothing else does (owner, 19 Dec: 60.4% of the active
  // corpus is stored that way, because the ATS adapters write 'job' when a posting names no employment type). The
  // expected sets below are the new contract, restated rather than loosened: Contract, Part-time and Internship keep
  // exactly the values they had.
  for (const [selection, expected] of [
    ['Full-time', ['full-time', 'job']],
    ['Contract', ['contract']],
    ['Part-time', ['part-time']],
    ['Internship', ['internship']],
    ['Full-time, Contract', ['full-time', 'contract', 'job']],
  ] as const) {
    it(`existing server/client filters accept canonical stored values: ${selection}`, () => {
      const values = rows.map(([raw]) => sourceEmploymentType('Engineer', raw));
      const clause = jobTypeOrClause(selection)!;
      // Expected sets are explicit, not generated from the shared filter helper.
      expect(values.filter(job_type => matchesPostgrestOr(clause, { job_type }))).toEqual([...expected]);
      expect(values.filter(value => matchesJobTypeFilter(value, selection))).toEqual([...expected]);
      expect(matchesPostgrestOr(clause, { job_type: null })).toBe(false);
      expect(matchesJobTypeFilter(null, selection)).toBe(false);
    });
  }
});


describe('observed ATS employment types', () => {
  it('returns null for unsupported labels, numeric codes, ambiguous values or no field', () => {
    for (const raw of ['seasonal', 7, 'full time or part time', 'job', 'other', '', undefined, ['full-time', 'part-time']]) {
      expect(observedEmploymentType('Engineer', raw)).toBeNull();
    }
    expect(observedEmploymentType('Engineer', employmentTypeCode('PART_TIME'))).toBe('part-time');
    expect(observedEmploymentType('Engineer', 'Contractor')).toBe('contract');
    expect(observedEmploymentType('Intern Engineer', 'FULL TIME')).toBe('internship');
  });

  it('Ashby maps the list field without interpreting the posting body or fetching details', async () => {
    const list = 'https://api.ashbyhq.com/posting-api/job-board/employment-test?includeCompensation=true';
    const raw = [
      ['Analyst', 'PartTime'], ['Design Technician', 'FullTime'], ['Consultant', 'Contract'],
      ['Campus Intern', undefined], ['Researcher', 'Seasonal'], ['Editor', undefined],
    ];
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\n');
      requests.push(url);
      if (url !== list) throw new Error('unexpected fetch');
      return new Response(JSON.stringify({ jobs: raw.map(([title, employmentType], index) => ({
        id: `ashby-${index}`, title, employmentType, isListed: true, location: 'New York, NY',
        descriptionPlain: 'Join our full-time engineering team.', jobUrl: `https://jobs.ashbyhq.com/employment-test/${index}`,
      })) }));
    });
    try {
      const jobs = await new AshbyAdapter().fetchJobs({
        id: 'employment-test', name: 'Example', type: 'ashby', target: 'employment-test', enabled: true,
      });
      expect(jobs.map(j => j.job_type)).toEqual(['part-time', 'full-time', 'contract', 'internship', null, null]);
      expect(requests).toEqual([list]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
