/**
 * Wave-2 candidate builder (vendor-wiring-v1). Turns the owner-supplied company list into board entries in the scheduled
 * planner's format ({id, name, type, target, enabled}) with enabled:false, citing each vendor's compatibility verdict.
 * Companies whose vendor verdict is gap are excluded and named with the reason. Never edits companies-scheduled.json,
 * company_seeds.json or the registry: the backend/publisher applies the candidates.
 *
 * Validation uses the planner's existing validateBoardList, loaded from scripts/test-ingest-board-scale.ts source text
 * (importing that file would run its whole suite) and compiled with esbuild, so the check always follows the current
 * validator code.
 *
 *   npx tsx scripts/vendor_wiring/wave2.ts [--list supplied/company_list_2026-12-01.json] [--out wave2_candidates.json]
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { transformSync } from 'esbuild';
import { VENDORS, CONTRACT_VERSION } from './compat';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
export const VALIDATOR_FILE = path.join(REPO, 'scripts', 'test-ingest-board-scale.ts');
const HOSTS: Record<string, RegExp> = {
  breezy: /^([a-z0-9-]+)\.breezy\.hr$/,
  personio: /^([a-z0-9-]+)\.jobs\.personio\.(de|com)$/,
  recruitee: /^([a-z0-9-]+)\.recruitee\.com$/,
  teamtailor: /^([a-z0-9-]+)\.teamtailor\.com$/,
};

export interface SuppliedCompany { vendor: string; company: string; careersUrl: string; boardHost: string; sheetRow: number }

export function loadValidator(file = VALIDATOR_FILE): (boards: unknown[], opts?: Record<string, number>) => { valid: boolean; errors: string[] } {
  const src = fs.readFileSync(file, 'utf-8');
  const start = src.indexOf('const ALLOWED_ATS');
  const fnStart = src.indexOf('export function validateBoardList(');
  if (start < 0 || fnStart < 0) throw new Error('validateBoardList not found in the validator file');
  let i = src.indexOf('): ValidationReport {', fnStart) + '): ValidationReport '.length;
  let depth = 0;
  do {
    if (src[i] === '{') depth++;
    if (src[i] === '}') depth--;
    i++;
  } while (depth > 0 && i < src.length);
  const slice = src.slice(start, i).replace('export function', 'function').replace(/export interface/g, 'interface');
  const js = transformSync(`${slice}\nreturn validateBoardList;`, { loader: 'ts', format: 'cjs' }).code;
  return new Function(js)();
}

export function classifyValidatorErrors(errors: string[]) {
  const out = { typeNotAllowed: [] as string[], bannedType: [] as string[], notEnabled: [] as string[], structural: [] as string[] };
  for (const e of errors) {
    if (e.includes('has invalid ATS type')) out.typeNotAllowed.push(e);
    else if (e.includes('explicitly banned/unsupported ATS')) out.bannedType.push(e);
    else if (e.includes('is not marked enabled')) out.notEnabled.push(e);
    else out.structural.push(e);
  }
  return out;
}

export function buildCandidates(list: { companies: SuppliedCompany[] }, validator = loadValidator()) {
  const verdicts = Object.fromEntries(VENDORS.map((v) => [v.vendor, v]));
  const candidates: Record<string, unknown>[] = [];
  const excluded: Record<string, unknown>[] = [];
  const problems: string[] = [];
  for (const c of list.companies) {
    const spec = verdicts[c.vendor];
    const m = HOSTS[c.vendor]?.exec(String(c.boardHost || '').toLowerCase());
    if (!spec || !m) {
      problems.push(`sheet row ${c.sheetRow}: cannot read a ${c.vendor} board token from host ${c.boardHost}`);
      continue;
    }
    const target = m[1];
    if (spec.verdict === 'gap') {
      excluded.push({ company: c.company, vendor: c.vendor, target, sheetRow: c.sheetRow, reason: `vendor verdict gap: ${spec.verdictReason}` });
      continue;
    }
    candidates.push({
      id: `${c.vendor}-${target}`, name: c.company, type: c.vendor, target, enabled: false,
      wave: 2, verdict: spec.verdict, glue: spec.glue, sheetRow: c.sheetRow, careersUrl: c.careersUrl,
      ...(c.vendor === 'personio' ? { personioHost: m[2], note: m[2] === 'com' ? 'adapter tries .jobs.personio.de first, then .com' : undefined } : {}),
    });
  }
  const res = validator(candidates.map(({ id, name, type, target, enabled }) => ({ id, name, type, target, enabled })), { minBoards: 0, expectedTotalShards: 1 });
  return {
    contractVersion: CONTRACT_VERSION, status: 'DRY_RUN_ONLY', wave: 2, allEnabled: false,
    source: 'scripts/vendor_wiring/supplied/company_list_2026-12-01.json (owner-supplied)',
    counts: { supplied: list.companies.length, candidates: candidates.length, excluded: excluded.length, problems: problems.length },
    candidates: candidates.map((c) => JSON.parse(JSON.stringify(c))), excluded, problems,
    validation: { validator: 'scripts/test-ingest-board-scale.ts validateBoardList (loaded from source, minBoards 0, 1 shard)',
      ...classifyValidatorErrors(res.errors),
      reading: 'structural must be empty; typeNotAllowed/bannedType are the owner decision to widen the scheduled allowlist (greenhouse, ashby, lever) and lift the recruitee ban; notEnabled is expected for enabled:false candidates' },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const listPath = path.resolve(HERE, arg('--list', 'supplied/company_list_2026-12-01.json'));
  const out = path.resolve(HERE, arg('--out', 'wave2_candidates.json'));
  const doc = buildCandidates(JSON.parse(fs.readFileSync(listPath, 'utf-8')));
  fs.writeFileSync(out, JSON.stringify(doc, null, 2) + '\n', 'utf-8');
  console.log(`candidates ${doc.counts.candidates}, excluded ${doc.counts.excluded}, problems ${doc.counts.problems}; structural errors ${doc.validation.structural.length}`);
}
