/**
 * Recruitee/Personio lane closeout (offline). Proves, against the planner validator in scripts/test-ingest-board-scale.ts
 * (the #997 widening, carried byte-identical):
 *   1. recruitee/personio entries validate only as enabled:false; breezy, teamtailor, zoho_recruit, keka, freshteam are
 *      rejected with their named reasons; every other vendor the 16k lane has seen is rejected.
 *   2. The 13 DRAFT rows from #1007 (routing/unsupported/{recruitee,personio}.json): unresolved, their only planner error is
 *      the missing target; with a placeholder target (test-only, never written) they validate; enabled:true is rejected.
 *   3. Mutation: a validator that silently allows one more vendor is caught by the allow-list pin.
 * Note: importing the validator module runs its own suite once (it calls runSuite() at load); that output comes first.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { validateBoardList, ValidationReport } from './test-ingest-board-scale';

type Board = { id: string; name: string; type: string; target: string; enabled: boolean };
type Validate = (b: Board[], o: { minBoards: number; expectedTotalShards: number }) => ValidationReport;

const here = path.dirname(fileURLToPath(import.meta.url));
const scale = path.join(here, 'scraper/custom_connector_scale/routing');
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(scale, p), 'utf8'));
const OPTS = { minBoards: 0, expectedTotalShards: 1 };
// Deliberate allow-list (#997). Changing it must change this line, in a PR that names the change.
const EXPECTED_ALLOWED = ['greenhouse', 'ashby', 'lever', 'recruitee', 'personio'];
const NAMED: Record<string, string> = {
  breezy: 'awaiting a real redacted feed sample', teamtailor: 'awaiting a real redacted feed sample',
  zoho_recruit: 'no connector yet', keka: 'no connector yet', freshteam: 'no connector yet',
};

let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  ok  ${name}`); } else { failed++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`); }
}

// Every vendor tag the lane has met: the 307-row triage, the supported manifests, and workday.
const triage = read('unsupported/triage_summary.json');
const lane = Object.keys(read('routing_summary.json').manifest_counts);
const VENDORS = [...new Set([...Object.keys(triage.by_vendor), ...lane, 'workday', ...EXPECTED_ALLOWED])].sort();

function allowListViolations(validate: Validate): string[] {
  const bad: string[] = [];
  for (const v of VENDORS) {
    const off = validate([{ id: `${v}-x`, name: `X ${v}`, type: v, target: 'x', enabled: false }], OPTS);
    const on = validate([{ id: `${v}-x`, name: `X ${v}`, type: v, target: 'x', enabled: true }], OPTS);
    const allowed = EXPECTED_ALLOWED.includes(v);
    const gated = v === 'recruitee' || v === 'personio';
    if (allowed && (gated ? !off.valid || on.valid : !on.valid)) bad.push(`${v}: expected accepted${gated ? ' only as enabled:false' : ''}`);
    if (!allowed && (off.valid || on.valid)) bad.push(`${v}: accepted but not in the deliberate allow-list`);
  }
  return bad;
}

console.log('\nRecruitee/Personio closeout');
const violations = allowListViolations(validateBoardList as Validate);
check(`allow-list is exactly ${EXPECTED_ALLOWED.join(', ')} across ${VENDORS.length} known vendors`, violations.length === 0, violations.join('; '));
for (const [v, why] of Object.entries(NAMED)) {
  const r = validateBoardList([{ id: `${v}-x`, name: `X ${v}`, type: v, target: 'x', enabled: false }], OPTS);
  check(`${v} rejected with its named reason`, !r.valid && r.errors.some((e) => e.includes(`"${v}" is not accepted yet: ${why}`)), r.errors.join('; '));
}

// Mutation: a validator that silently accepts bamboohr must be caught.
const widened: Validate = (b, o) => (b.every((x) => x.type === 'bamboohr') ? { valid: true, errors: [] } : validateBoardList(b, o));
check('mutation: silent allow-list addition (bamboohr) is caught', allowListViolations(widened).some((s) => s.startsWith('bamboohr')));

// The 13 DRAFT rows.
const entries: any[] = ['recruitee', 'personio'].flatMap((v) => read(`unsupported/${v}.json`).entries);
check('13 draft rows (6 recruitee + 7 personio)', entries.length === 13 && entries.filter((e) => e.vendor === 'recruitee').length === 6);
check('all 13 are enabled:false, unresolved, target null', entries.every((e) => e.enabled === false && e.status === 'unresolved' && e.target === null));
const asPlanner = (e: any, target: string, enabled = false): Board =>
  ({ id: `${e.vendor}-row${e.source_row}`, name: e.company_name, type: e.vendor, target, enabled });
for (const e of entries) {
  const unresolved = validateBoardList([asPlanner(e, e.target ?? '')], OPTS);
  const onlyTarget = unresolved.errors.length === 1 && unresolved.errors[0].includes('has empty target token');
  const placeholder = validateBoardList([asPlanner(e, `placeholder-${e.source_row}`)], OPTS);
  const activated = validateBoardList([asPlanner(e, `placeholder-${e.source_row}`, true)], OPTS);
  check(`row ${e.source_row} ${e.vendor} "${e.company_name}": only error is the missing target; validates once resolved; enabled:true rejected`,
    onlyTarget && placeholder.valid && !activated.valid && activated.errors.some((x) => x.includes('must stay enabled:false')),
    [...unresolved.errors, ...placeholder.errors].join('; '));
}
// Finding, pinned not patched: the export states "Full Creative" for rows 5551 (full.io) and 5552 (fullcreative.com).
// Renaming either would fabricate a field, so the combined list fails on exactly that duplicate until the owner decides.
const together = validateBoardList(entries.map((e) => asPlanner(e, `placeholder-${e.source_row}`)), OPTS);
check('all 13 together: the only error is the export\'s duplicate "Full Creative" (rows 5551/5552)',
  together.errors.length === 1 && together.errors[0] === 'Duplicate company name for ATS "recruitee": "Full Creative"', together.errors.join('; '));
const deduped = validateBoardList(entries.filter((e) => e.source_row !== 5552).map((e) => asPlanner(e, `placeholder-${e.source_row}`)), OPTS);
check('without row 5552 the other 12 validate together', deduped.valid, deduped.errors.join('; '));

// Mutations on a draft row.
const e0 = entries[0];
check('mutation: enabled:true row rejected', !validateBoardList([asPlanner(e0, 'placeholder-x', true)], OPTS).valid);
check('mutation: fabricated URL target rejected', !validateBoardList([asPlanner(e0, `https://${e0.vendor}.example/x`)], OPTS).valid);

console.log(`\nCloseout summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
