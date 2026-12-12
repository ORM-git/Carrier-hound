import fs from 'fs';
import path from 'path';
import { isEmployerAtsSourceType } from '/tmp/con/src/lib/jobs/atsSourceTypes';
const raw = JSON.parse(fs.readFileSync(path.resolve('scripts/config/companies-scheduled.json'), 'utf-8'));
let sources = raw.filter((s: any) => s.enabled);
sources.sort((a: any, b: any) => (isEmployerAtsSourceType(a.type) ? 0 : 1) - (isEmployerAtsSourceType(b.type) ? 0 : 1));
const out: any = {};
for (let s = 0; s < 12; s++) {
  out[s] = sources.filter((_: any, i: number) => i % 12 === s)
    .map((x: any) => `${String(x.type).toLowerCase()}:${String(x.target).toLowerCase()}`);
}
fs.writeFileSync('/tmp/slices.json', JSON.stringify(out));
console.log(JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]: any) => [k, v.length]))));
