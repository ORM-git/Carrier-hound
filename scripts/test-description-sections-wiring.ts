/**
 * The cap lift only exists if ingest actually hands the untruncated body to the sections extractor.
 *
 * `buildDescriptionSectionModel` takes `descriptionFull` (cell 8 of test-description-sections.ts proves it parses when
 * supplied), but the parameter on `descriptionSectionsFields` is optional, so a call site that forgets it still
 * compiles and still passes every other cell - the extractor would quietly keep parsing the stored 4,000-char body,
 * which is the inert state the lift was written to end.
 *
 * So this cell reads the source and holds the wiring: the signature carries the parameter, and every call site passes
 * `original.descriptionFull`. It fails on main's ingest.ts, where the parameter does not exist at all.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const source = readFileSync(path.join(process.cwd(), 'scripts/ingest.ts'), 'utf8');

let cells = 0;
function ok(name: string, fn: () => void) {
  fn();
  cells += 1;
  console.log(`  ok ${cells} - ${name}`);
}

ok('descriptionSectionsFields declares the untruncated-body parameter', () => {
  const signature = source.match(/function descriptionSectionsFields\([^)]*\)/);
  assert.ok(signature, 'descriptionSectionsFields is not in scripts/ingest.ts');
  assert.match(signature![0], /descriptionFull\??:\s*string\s*\|\s*null/, 'the signature has no descriptionFull parameter');
});

ok('the extractor receives it as descriptionFull, not as the truncated body', () => {
  assert.match(
    source,
    /descriptionFull:\s*descriptionFull\s*\?\?\s*null/,
    'buildDescriptionSectionModel is not given the untruncated body'
  );
});

ok('every call site passes the adapter body through', () => {
  // Calls that build the sections fields for a row: each one must carry the fourth argument. A call with three
  // arguments is the inert shape this cell exists to catch.
  const calls = [...source.matchAll(/descriptionSectionsFields\(([^;]*?)\)/g)]
    .map((m) => m[1])
    .filter((args) => !args.includes('description: string')); // the declaration itself
  assert.ok(calls.length >= 5, `expected at least 5 call sites, found ${calls.length}`);
  const missing = calls.filter((args) => !args.includes('descriptionFull'));
  assert.equal(missing.length, 0, `call site(s) without the untruncated body: ${missing.length}`);
});

console.log(`description sections wiring: ${cells} cells passed`);
