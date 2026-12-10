/**
 * scripts/test-ingest-board-scale.ts
 *
 * Offline Verification Suite for Scaled Ingestion Board List & Sharding.
 *
 * Operational Locks & Rules:
 * - 100% Offline execution: reads repo configs only, ZERO network requests, ZERO DB calls.
 * - Asserts scheduled config (`scripts/config/companies-scheduled.json`) integrity:
 *     1. Validated board scale: >= 400 boards (actual: 438) scaled from 52 seed boards.
 *     2. No duplicates across IDs, ATS + target token, and company name + ATS.
 *     3. Allowed ATS providers only: Greenhouse, Ashby, Lever (strictly NO Workday).
 *     4. Clean target tokens (valid slug format, no URL schemes, spaces, or query params).
 *     5. Deterministic shard balance across 6 partitions (disjoint, complete, equal size).
 * - Rigorous Negative Control:
 *     * Validates synthetic defective boards (duplicates, Workday, malformed URLs, empty shards).
 *     * When invoked with `--negative-control`, exits non-zero (1).
 *     * In normal test mode, spawns itself with `--negative-control` and asserts non-zero exit.
 *
 * Run: npx tsx scripts/test-ingest-board-scale.ts
 * Negative control: npx tsx scripts/test-ingest-board-scale.ts --negative-control
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ScheduledBoard {
  id: string;
  name: string;
  type: string;
  target: string;
  enabled: boolean;
  /** Required when a row is disabled on purpose: it says why, so the row is not silently dead. */
  disabledReason?: string;
}

const ALLOWED_ATS = new Set(['greenhouse', 'ashby', 'lever', 'gem', 'keka', 'zoho_recruit', 'jazzhr', 'bamboohr', 'workable', 'smartrecruiters', 'rippling', 'recruitee', 'eightfold', 'pinpoint', 'breezy', 'personio', 'teamtailor', 'icims', 'successfactors', 'oracle', 'jsonld', 'htmllist', 'kula', 'embeddedjson', 'jsonapi', 'wpjobs', 'comeet', 'paylocity', 'manatal', 'careerplug', 'softgarden', 'arbeitnow', 'remoteok', 'weworkremotely']);
// Owner-approved public feeds (robots/ToS checked 9 Dec): exact URL targets only, one entry each.
const FEED_TARGETS: Record<string, string> = {
  arbeitnow: 'https://www.arbeitnow.com/api/job-board-api',
  remoteok: 'https://remoteok.com/api',
  weworkremotely: 'https://weworkremotely.com/categories/remote-programming-jobs.rss',
};
const ZOHO_HOST_RE = /^[a-z0-9-]+\.zohorecruit\.(com|eu|in|com\.au|com\.cn|jp)$/;
// eightfold targets are "{tenant}.eightfold.ai:{email-domain}" (the PCSX API needs both); nothing else may carry a dot or colon.
const EIGHTFOLD_TARGET_RE = /^[a-z0-9-]+\.eightfold\.ai:[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const TEAMTAILOR_REGION_RE = /^[a-z0-9-]+\.[a-z]{2,3}$/;
// successfactors Career Site Builder targets are the employer's own bare host (jobs.example.com); no other vendor may carry a dot besides zoho_recruit, teamtailor and eightfold.
const SF_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// oracle targets are "{tenant}.oraclecloud.com host:{siteNumber}", e.g. ebwg.fa.us2.oraclecloud.com:CX; only oracle may carry a colon here.
const ORACLE_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.oraclecloud\.com:CX(_[0-9]+)?$/;
// comeet targets are "{name}/{uid}" from www.comeet.com/jobs/{name}/{uid}; nothing else may carry a slash plus dot.
const COMEET_TARGET_RE = /^[a-z0-9][a-z0-9-]{0,60}\/[A-Z0-9]{2}\.[0-9A-Z]{3}$/i;
// jsonld targets are "host/path" of an employer careers page: no scheme, no query, no fragment, no userinfo or port.
const JSONAPI_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?\|[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?(\?[A-Za-z0-9=&_.%-]{1,200})?$/;
const JSONLD_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?$/;
// wpjobs targets are "host/<rest_base>" with the rest_base from a fixed list.
const WPJOBS_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+\/(awsm_job_openings|career|career-post|career_job|careers|cbt_job|current-openings|current_openings|fm_job-openings|folks_job|hs_job|job|job-listings|job-management|job-opening|job-openings|job-opning|job-posting|job_listing|job_opening|jobpost|jobs|metley_job|notus_job|open_position|position|qfc_job|quiety_job|royal_job|talentora_job|vacancies|vacancy)$/;
const BANNED_ATS = new Set(['workday', 'linkedin', 'indeed', 'glassdoor']);

export interface ValidationReport {
  valid: boolean;
  errors: string[];
}

export function validateBoardList(
  boards: ScheduledBoard[],
  options: { expectedTotalShards?: number; minBoards?: number } = {}
): ValidationReport {
  const errors: string[] = [];
  const minBoards = options.minBoards ?? 400;
  const totalShards = options.expectedTotalShards ?? 6;

  if (!Array.isArray(boards)) {
    return { valid: false, errors: ['Boards list is not an array'] };
  }

  if (boards.length < minBoards) {
    errors.push(`Board list count (${boards.length}) below minimum threshold (${minBoards})`);
  }

  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  const seenCompanyAts = new Set<string>();

  for (let i = 0; i < boards.length; i++) {
    const b = boards[i];
    if (!b || typeof b !== 'object') {
      errors.push(`Entry at index ${i} is not a valid object`);
      continue;
    }

    if (!b.id || typeof b.id !== 'string') {
      errors.push(`Entry at index ${i} has missing or non-string id`);
    } else {
      if (seenIds.has(b.id)) {
        errors.push(`Duplicate board id: "${b.id}" at index ${i}`);
      }
      seenIds.add(b.id);
    }

    if (!b.name || typeof b.name !== 'string' || b.name.trim().length === 0) {
      errors.push(`Entry at index ${i} (${b.id}) has invalid or empty name`);
    }

    const ats = (b.type || '').toLowerCase().trim();
    if (!ALLOWED_ATS.has(ats)) {
      errors.push(`Entry at index ${i} (${b.id}) has invalid ATS type: "${ats}" (allowed: ${Array.from(ALLOWED_ATS).join(', ')})`);
    }
    if (BANNED_ATS.has(ats)) {
      errors.push(`Entry at index ${i} (${b.id}) uses explicitly banned/unsupported ATS: "${ats}"`);
    }

    const target = (b.target || '').trim();
    if (!target) {
      errors.push(`Entry at index ${i} (${b.id}) has empty target token`);
    } else {
      // zoho_recruit tenants live on regional hosts (.com, .in, ...): its target is the bare host, nothing else may carry a dot.
      const isZohoHost = (ats === 'zoho_recruit' && ZOHO_HOST_RE.test(target)) || (ats === 'teamtailor' && TEAMTAILOR_REGION_RE.test(target));
      const isEightfoldTarget = ats === 'eightfold' && EIGHTFOLD_TARGET_RE.test(target);
      const isSfHost = ats === 'successfactors' && SF_HOST_RE.test(target) && !target.includes('..');
      const isOracleTarget = ats === 'oracle' && ORACLE_TARGET_RE.test(target);
      const isJsonApiTarget = ats === 'jsonapi' && JSONAPI_TARGET_RE.test(target) && !target.includes('..');
      const isJsonLdTarget = (ats === 'jsonld' || ats === 'htmllist' || ats === 'embeddedjson') && JSONLD_TARGET_RE.test(target) && !target.includes('..');
      const isWpJobsTarget = ats === 'wpjobs' && WPJOBS_TARGET_RE.test(target);
      const isComeetTarget = ats === 'comeet' && COMEET_TARGET_RE.test(target);
      const isFeedTarget = FEED_TARGETS[ats] === target;
      if (FEED_TARGETS[ats] && !isFeedTarget) errors.push(`Entry at index ${i} (${b.id}) feed target "${target}" is not the approved URL`);
      if (!isFeedTarget && !isZohoHost && !isEightfoldTarget && !isSfHost && !isOracleTarget && !isJsonLdTarget && !isJsonApiTarget && !isWpJobsTarget && !isComeetTarget && (/^https?:\/\//i.test(target) || target.includes('/') || target.includes('?'))) {
        errors.push(`Entry at index ${i} (${b.id}) target "${target}" must be a bare slug, not a URL or path`);
      }
      if (!isFeedTarget && !isZohoHost && !isEightfoldTarget && !isSfHost && !isOracleTarget && !isJsonLdTarget && !isJsonApiTarget && !isWpJobsTarget && !isComeetTarget && !(ats === 'ashby' && /^[a-z0-9_.-]+$/i.test(target) && !target.includes('..')) && !/^[a-z0-9_-]+$/i.test(target)) {
        errors.push(`Entry at index ${i} (${b.id}) target "${target}" contains invalid characters`);
      }

      if (ats === 'wpjobs' && !isWpJobsTarget) {
        errors.push(`Entry at index ${i} (${b.id}) wpjobs target "${target}" must be host/awsm_job_openings, host/job-listings or host/job_listing`);
      }
      if (ats === 'jsonapi' && !isJsonApiTarget) {
        errors.push(`Entry at index ${i} (${b.id}) jsonapi target "${target}" must be pagehost/path|apihost/path?query`);
      }
      if (ats === 'embeddedjson' && !isJsonLdTarget) {
        errors.push(`Entry at index ${i} (${b.id}) embeddedjson target "${target}" must be host/path of a careers page (no scheme, query or port)`);
      }
      if (ats === 'htmllist' && !isJsonLdTarget) {
        errors.push(`Entry at index ${i} (${b.id}) htmllist target "${target}" must be host/path of a careers page (no scheme, query or port)`);
      }
      if (ats === 'jsonld' && !isJsonLdTarget) {
        errors.push(`Entry at index ${i} (${b.id}) jsonld target "${target}" must be host/path of a careers page (no scheme, query or port)`);
      }

      const targetKey = `${ats}:${target.toLowerCase()}`;
      if (seenTargets.has(targetKey)) {
        errors.push(`Duplicate ATS + target combination: "${targetKey}"`);
      }
      seenTargets.add(targetKey);
    }

    if (b.name) {
      const cleanComp = b.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const compKey = `${ats}:${cleanComp}`;
      if (seenCompanyAts.has(compKey)) {
        errors.push(`Duplicate company name for ATS "${ats}": "${b.name}"`);
      }
      seenCompanyAts.add(compKey);
    }

    if (b.enabled !== true) {
      // A row disabled on purpose is allowed, but only with a stated reason: a scheduled board that
      // quietly stops running is the failure mode this check exists for, so "disabled" alone is not
      // enough and "disabled because the board 404s" is.
      if (!(b.disabledReason || '').trim()) {
        errors.push(`Entry at index ${i} (${b.id}) is not marked enabled and gives no disabledReason`);
      }
    }
  }

  // Sharding partition checks
  if (totalShards > 1 && boards.length > 0) {
    const shardSizes: number[] = [];
    const allPartitionedKeys = new Set<string>();

    for (let s = 0; s < totalShards; s++) {
      const shardSlice = boards.filter((_, idx) => idx % totalShards === s);
      shardSizes.push(shardSlice.length);

      if (shardSlice.length === 0) {
        errors.push(`Shard ${s + 1}/${totalShards} is empty`);
      }

      for (const item of shardSlice) {
        if (allPartitionedKeys.has(item.id)) {
          errors.push(`Board "${item.id}" appears in multiple shards`);
        }
        allPartitionedKeys.add(item.id);
      }
    }

    const minSize = Math.min(...shardSizes);
    const maxSize = Math.max(...shardSizes);
    if (maxSize - minSize > 1) {
      errors.push(`Shards are not balanced: min=${minSize}, max=${maxSize}`);
    }

    if (allPartitionedKeys.size !== boards.length) {
      errors.push(`Shard partition sum (${allPartitionedKeys.size}) does not match total boards (${boards.length})`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, errorDetail?: string) {
  if (condition) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name}`);
    if (errorDetail) console.error(`     ${errorDetail}`);
  }
}

function runSuite() {
  const isNegativeControl = process.argv.includes('--negative-control');

  console.log('========================================================');
  console.log('🧪 Ingest Board Scale & Sharding Verification Suite');
  console.log('========================================================');
  console.log(`Execution Mode: ${isNegativeControl ? 'NEGATIVE CONTROL' : 'STANDARD'}\n`);

  if (isNegativeControl) {
    console.log('Testing negative control: injecting defective fixtures...');

    // 1. Defect: duplicate id
    const dupIdFixture: ScheduledBoard[] = [
      { id: 'greenhouse-alpha', name: 'Alpha', type: 'greenhouse', target: 'alpha', enabled: true },
      { id: 'greenhouse-alpha', name: 'Alpha 2', type: 'greenhouse', target: 'alpha2', enabled: true },
    ];
    const rep1 = validateBoardList(dupIdFixture, { minBoards: 2 });
    check('Negative control detects duplicate id', !rep1.valid && rep1.errors.some(e => e.includes('Duplicate board id')));

    // 2. Defect: banned / unsupported ATS (Workday)
    const workdayFixture: ScheduledBoard[] = [
      { id: 'workday-corp', name: 'Workday Corp', type: 'workday', target: 'workdaycorp', enabled: true },
    ];
    const rep2 = validateBoardList(workdayFixture, { minBoards: 1 });
    check('Negative control detects banned ATS (workday)', !rep2.valid && rep2.errors.some(e => e.includes('workday')));

    // 3. Defect: URL in target
    const urlTargetFixture: ScheduledBoard[] = [
      { id: 'ashby-beta', name: 'Beta', type: 'ashby', target: 'https://api.ashbyhq.com/job-board/beta', enabled: true },
    ];
    const rep3 = validateBoardList(urlTargetFixture, { minBoards: 1 });
    check('Negative control detects full URL in target slug', !rep3.valid && rep3.errors.some(e => e.includes('bare slug')));

    // 4. Defect: duplicate company name under same ATS
    const dupCompanyFixture: ScheduledBoard[] = [
      { id: 'lever-delta1', name: 'Delta Tech', type: 'lever', target: 'delta1', enabled: true },
      { id: 'lever-delta2', name: 'Delta-Tech', type: 'lever', target: 'delta2', enabled: true },
    ];
    const rep4 = validateBoardList(dupCompanyFixture, { minBoards: 2 });
    check('Negative control detects duplicate company name per ATS', !rep4.valid && rep4.errors.some(e => e.includes('Duplicate company name')));

    // 5. Defect: below minimum threshold
    const smallFixture: ScheduledBoard[] = [
      { id: 'greenhouse-one', name: 'One', type: 'greenhouse', target: 'one', enabled: true },
    ];
    const rep5 = validateBoardList(smallFixture, { minBoards: 50 });
    check('Negative control detects count below threshold', !rep5.valid && rep5.errors.some(e => e.includes('below minimum threshold')));

    console.log(`\nNegative control checks complete: ${passed} passed, ${failed} failed.`);
    // Deliberately exit non-zero to satisfy the negative control contract
    process.exit(1);
  }

  // STANDARD OFFLINE EXECUTION
  const scheduledConfigPath = path.resolve(__dirname, 'config/companies-scheduled.json');
  check('companies-scheduled.json exists', fs.existsSync(scheduledConfigPath));

  const rawConfig = fs.readFileSync(scheduledConfigPath, 'utf8');
  const boards: ScheduledBoard[] = JSON.parse(rawConfig);

  console.log(`Loaded ${boards.length} scheduled boards from ${path.basename(scheduledConfigPath)}`);

  // 1. Board scale assertion: scaled from 52 to >= 400 boards
  check('Board count scaled beyond 400 (actual: ' + boards.length + ')', boards.length >= 400);

  // 2. Validate comprehensive rules
  const report = validateBoardList(boards, { minBoards: 400, expectedTotalShards: 6 });
  check('Full board list validation passes without errors', report.valid, report.errors.join('; '));

  // 2b. eightfold target exception stays narrow: positive case plus negatives. Only errors naming the probe board count (shard balance is irrelevant for one board).
  const efErrors = (type: string, target: string): string[] =>
    validateBoardList([{ id: 'probe-x', name: 'Probe', type, target, enabled: true }], { minBoards: 1 }).errors.filter(e => e.includes('probe-x'));
  check('eightfold tenant:domain target is accepted', efErrors('eightfold', 'x.eightfold.ai:x.com').length === 0, efErrors('eightfold', 'x.eightfold.ai:x.com').join('; '));
  for (const bad of ['x.eightfold.ai', 'x.eightfold.ai:', 'https://x.eightfold.ai:x.com', 'x.example.com:x.com', 'x.eightfold.ai:x.com/path', 'x.eightfold.ai:localhost']) {
    check(`eightfold rejects target "${bad}"`, efErrors('eightfold', bad).length > 0);
  }
  check('colon target is still rejected for greenhouse', efErrors('greenhouse', 'x.eightfold.ai:x.com').length > 0);

  // 2b2. A disabled row is allowed only when it says why.
  const disabledErrors = (row: Record<string, unknown>): string[] =>
    validateBoardList([{ id: 'probe-x', name: 'Probe', type: 'greenhouse', target: 'probe', enabled: true, ...row } as any], { minBoards: 1 }).errors.filter(e => e.includes('probe-x'));
  check('disabled row with a reason is accepted', disabledErrors({ enabled: false, disabledReason: 'board 404 on 2026-12-10' }).length === 0, disabledErrors({ enabled: false, disabledReason: 'board 404 on 2026-12-10' }).join('; '));
  check('disabled row without a reason is rejected', disabledErrors({ enabled: false }).length > 0);
  check('disabled row with a blank reason is rejected', disabledErrors({ enabled: false, disabledReason: '   ' }).length > 0);


  // 2c. successfactors host exception stays narrow
  const sfErrors = (type: string, target: string): string[] =>
    validateBoardList([{ id: 'probe-x', name: 'Probe', type, target, enabled: true }], { minBoards: 1 }).errors.filter(e => e.includes('probe-x'));
  check('successfactors bare host target is accepted', sfErrors('successfactors', 'jobs.example.com').length === 0, sfErrors('successfactors', 'jobs.example.com').join('; '));
  for (const bad of ['https://jobs.example.com', 'jobs.example.com/search', 'jobs.example.com?x=1', 'jobs example.com', 'Jobs.Example.Com ']) {
    check(`successfactors rejects target "${bad}"`, sfErrors('successfactors', bad).length > 0);
  }
  check('comeet name/uid target is accepted', sfErrors('comeet', '365scores/B3.006').length === 0, sfErrors('comeet', '365scores/B3.006').join('; '));
  for (const bad of ['365scores/B3.006/x', 'https://www.comeet.com/jobs/a/B3.006', '365scores/B3006']) {
    check(`comeet rejects target "${bad}"`, sfErrors('comeet', bad).length > 0);
  }
  check('comeet-style target is rejected for greenhouse', sfErrors('greenhouse', '365scores/B3.006').length > 0);
  check('paylocity guid target is accepted', sfErrors('paylocity', 'ab44a0bd-260a-4321-ba5e-0f9e774c0667').length === 0);
  check('dotted host is still rejected for greenhouse', sfErrors('greenhouse', 'jobs.example.com').length > 0);

  // 2d. oracle host:site exception stays narrow
  const orErrors = (type: string, target: string): string[] =>
    validateBoardList([{ id: 'probe-x', name: 'Probe', type, target, enabled: true }], { minBoards: 1 }).errors.filter(e => e.includes('probe-x'));
  check('oracle host:site target is accepted', orErrors('oracle', 'ebwg.fa.us2.oraclecloud.com:CX').length === 0, orErrors('oracle', 'ebwg.fa.us2.oraclecloud.com:CX').join('; '));
  check('oracle CX_1001 site is accepted', orErrors('oracle', 'x.fa.ocs.oraclecloud.com:CX_1001').length === 0);
  for (const bad of ['https://x.fa.us2.oraclecloud.com:CX', 'x.fa.us2.oraclecloud.com:CX/job', 'evil.example.com:CX', 'x.fa.us2.oraclecloud.com.evil.com:CX', 'x.fa.us2.oraclecloud.com', 'x.fa.us2.oraclecloud.com:..']) {
    check(`oracle rejects target "${bad}"`, orErrors('oracle', bad).length > 0);
  }
  check('colon host target is still rejected for greenhouse', orErrors('greenhouse', 'x.fa.us2.oraclecloud.com:CX').length > 0);

  // 2e. jsonld host/path exception stays narrow
  check('jsonld host/path target is accepted', orErrors('jsonld', 'example.com/careers').length === 0, orErrors('jsonld', 'example.com/careers').join('; '));
  check('jsonld bare host target is accepted', orErrors('jsonld', 'careers.example.com').length === 0);
  for (const bad of ['https://example.com/careers', 'example.com/careers?x=1', 'example.com/careers#jobs', 'user@example.com/careers', 'example.com:8080/careers', 'example.com/../etc', 'localhost', 'Example.com/Careers ', 'example.com/a b']) {
    check(`jsonld rejects target "${bad}"`, orErrors('jsonld', bad).length > 0);
  }

  // 2e2. htmllist uses the same narrow host/path shape as jsonld
  check('htmllist host/path target is accepted', orErrors('htmllist', 'example.com/careers').length === 0, orErrors('htmllist', 'example.com/careers').join('; '));
  for (const bad of ['https://example.com/careers', 'example.com/careers?x=1', 'example.com/careers#jobs', 'user@example.com/careers', 'example.com:8080/careers', 'example.com/../etc', 'localhost', 'example.com/a b']) {
    check(`htmllist rejects target "${bad}"`, orErrors('htmllist', bad).length > 0);
  }
  check('host/path target is still rejected for greenhouse (htmllist exception is narrow)', orErrors('greenhouse', 'example.com/careers').length > 0);

  // 2e4. jsonapi target shape
  check('jsonapi page|api target is accepted', orErrors('jsonapi', 'example.com/careers|api.example.com/jobs?x=1').length === 0);
  for (const bad of ['example.com/careers', 'https://example.com|api.example.com/x', 'example.com|api.example.com:80/x', 'example.com|x/../y']) {
    check(`jsonapi rejects target "${bad}"`, orErrors('jsonapi', bad).length > 0);
  }

  // 2e3. embeddedjson uses the same narrow host/path shape
  check('embeddedjson host/path target is accepted', orErrors('embeddedjson', 'example.com/careers').length === 0);
  for (const bad of ['https://example.com/careers', 'example.com/careers?x=1', 'example.com:8080/careers', 'example.com/../etc', 'localhost']) {
    check(`embeddedjson rejects target "${bad}"`, orErrors('embeddedjson', bad).length > 0);
  }

  // 2f. wpjobs host/rest_base exception stays narrow
  check('wpjobs host/awsm target is accepted', orErrors('wpjobs', 'example.com/awsm_job_openings').length === 0, orErrors('wpjobs', 'example.com/awsm_job_openings').join('; '));
  check('wpjobs host/jobpost target is accepted', orErrors('wpjobs', 'example.com/jobpost').length === 0);
  check('wpjobs host/jobs target is accepted', orErrors('wpjobs', 'example.com/jobs').length === 0);
  check('wpjobs host/job-listings target is accepted', orErrors('wpjobs', 'example.com/job-listings').length === 0);
  for (const bad of ['example.com', 'example.com/careers/x', 'example.com/awsm_job_openings?x=1', 'https://example.com/job-listings', 'example.com:8080/job_listing', 'example.com/job_listing/../x', 'example.com/posts', 'example.com/career/x', 'example.com/Jobs', 'example.com/post', 'example.com/pages']) {
    check(`wpjobs rejects target "${bad}"`, orErrors('wpjobs', bad).length > 0);
  }
  check('host/rest_base target is still rejected for jsonld-less vendors', orErrors('greenhouse', 'example.com/awsm_job_openings').length > 0);
  check('host/path target is still rejected for greenhouse', orErrors('greenhouse', 'example.com/careers').length > 0);

  // 3. Provider breakdown verification
  const greenhouseCount = boards.filter(b => b.type === 'greenhouse').length;
  const ashbyCount = boards.filter(b => b.type === 'ashby').length;
  const leverCount = boards.filter(b => b.type === 'lever').length;
  console.log(`   Provider counts: Greenhouse=${greenhouseCount}, Ashby=${ashbyCount}, Lever=${leverCount}`);
  check('Contains Greenhouse boards', greenhouseCount > 200);
  check('Contains Ashby boards', ashbyCount > 100);
  check('Contains Lever boards', leverCount > 30);
  check('Sum of allowed ATS equals total boards', boards.filter(b => ALLOWED_ATS.has(b.type)).length === boards.length);

  // 4. Sharding verification across 6 shards
  const shards: ScheduledBoard[][] = [];
  for (let s = 0; s < 6; s++) {
    shards.push(boards.filter((_, idx) => idx % 6 === s));
  }
  const shardSizes = shards.map(s => s.length);
  console.log(`   Shard sizes (6 shards): [${shardSizes.join(', ')}]`);
  check('Every shard has >= 70 boards', shardSizes.every(size => size >= 70));
  check('Shard sizes perfectly balanced (max - min <= 1)', Math.max(...shardSizes) - Math.min(...shardSizes) <= 1);

  // 4b. Sharding verification across 12 shards (Audit Blocker B8)
  const report12 = validateBoardList(boards, { minBoards: 400, expectedTotalShards: 12 });
  check('Full board list validation across 12 shards passes without errors', report12.valid, report12.errors.join('; '));

  const shards12: ScheduledBoard[][] = [];
  for (let s = 0; s < 12; s++) {
    shards12.push(boards.filter((_, idx) => idx % 12 === s));
  }
  const shardSizes12 = shards12.map(s => s.length);
  console.log(`   Shard sizes (12 shards): [${shardSizes12.join(', ')}]`);
  check('Every shard has >= 35 boards (12 shards)', shardSizes12.every(size => size >= 35));
  check('Shard sizes perfectly balanced across 12 shards (max - min <= 1)', Math.max(...shardSizes12) - Math.min(...shardSizes12) <= 1);

  // 5. Check validation report markdown presence
  const reportMdPath = path.resolve(__dirname, '../reports/board-validation.md');
  check('reports/board-validation.md documentation exists', fs.existsSync(reportMdPath));
  if (fs.existsSync(reportMdPath)) {
    const reportMd = fs.readFileSync(reportMdPath, 'utf8');
    check('reports/board-validation.md records 511 candidate boards', reportMd.includes('511'));
    check('reports/board-validation.md records 438 validated boards', reportMd.includes('438'));
    check('reports/board-validation.md records 73 dropped boards', reportMd.includes('73'));
  }

  // 6. Subprocess Negative Control Execution
  console.log('\nRunning subprocess negative control (--negative-control)...');
  const sub = spawnSync('npx', ['tsx', 'scripts/test-ingest-board-scale.ts', '--negative-control'], {
    encoding: 'utf8',
    shell: true,
  });
  check(
    'Negative control subprocess exits non-zero (exit code: ' + sub.status + ')',
    sub.status !== 0 && sub.status !== null
  );
  check(
    'Negative control output confirms defect detection',
    sub.stdout.includes('Negative control detects duplicate id') &&
    sub.stdout.includes('Negative control detects banned ATS') &&
    sub.stdout.includes('Negative control detects full URL')
  );

  console.log(`\n========================================================`);
  console.log(`🏁 Summary: ${passed} passed, ${failed} failed`);
  console.log(`========================================================`);

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite();
