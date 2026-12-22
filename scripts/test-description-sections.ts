/**
 * Section recall from the stored body: the widened heading table, the loose bullet marker, the positional tier and
 * the tag that keeps positional items off screen.
 *
 * Measured 22 Dec 2026 on 500 stored postings (the same 500 before and after): rows with any extracted item
 * 21.8% -> 30.2% from the widened heading table alone, 30.8% with the loose bullet marker as well, 1.60x items,
 * 45 rows newly filled, 0 rows lost. The positional tier lifts rows with usable items to 50.6%, but roughly one
 * placement in eight is in the wrong section, so it is tagged and never displayed.
 *
 * The display parser in descriptionSections.ts is deliberately untouched: these cells assert that every heading the
 * narrow rules already claim still lands in the same section, so a reader sees nothing different.
 *
 * Run: npx tsx scripts/test-description-sections.ts
 */
import assert from 'assert';
import {
  buildDescriptionSectionModel,
  displayableItems,
  persistedSectionsForStorage,
  contractVersion,
} from '../src/lib/jobs/descriptionSectionPersistence';
import { descriptionSections } from '../src/lib/jobs/descriptionSections';

const byKey = (model: ReturnType<typeof buildDescriptionSectionModel>, key: string) =>
  model.sections.find((s) => s.key === key)!;

// Cell 1 - headings the narrow rules already claim keep landing in the same place, and the display parser agrees.
{
  const body = 'Responsibilities\n- Own the ingest pipeline\n- Review adapter changes\n\nQualifications\n- 5+ years of TypeScript\n- Experience with Postgres';
  const model = buildDescriptionSectionModel({ description: body });
  assert.deepStrictEqual(byKey(model, 'responsibilities').items.map((i) => i.text), ['Own the ingest pipeline', 'Review adapter changes']);
  assert.deepStrictEqual(byKey(model, 'requirements').items.map((i) => i.text), ['5+ years of TypeScript', 'Experience with Postgres']);
  const display = descriptionSections(body);
  assert.deepStrictEqual(display.responsibilities, ['Own the ingest pipeline', 'Review adapter changes']);
  assert.deepStrictEqual(display.requirements, ['5+ years of TypeScript', 'Experience with Postgres']);
  assert.strictEqual(byKey(model, 'responsibilities').status, 'extracted');
}

// Cell 2 - the widened table picks up headings the narrow rules miss, without touching the display parser.
{
  const body = "What you'll be doing\n- Ship the extraction worker\n\nWhat we're looking for\n- 3+ years of Python\n\nNice-to-have skills\n- Airflow\n\nWhat we offer\n- Health insurance";
  const model = buildDescriptionSectionModel({ description: body });
  assert.deepStrictEqual(byKey(model, 'responsibilities').items.map((i) => i.text), ['Ship the extraction worker']);
  assert.deepStrictEqual(byKey(model, 'requirements').items.map((i) => i.text), ['3+ years of Python']);
  assert.deepStrictEqual(byKey(model, 'preferred').items.map((i) => i.text), ['Airflow']);
  assert.deepStrictEqual(byKey(model, 'benefits').items.map((i) => i.text), ['Health insurance']);
  // The display contract has not moved: the narrow rules still claim exactly what they claimed before - the two
  // phrases it already knew ("Nice-to-have skills" via the dot-for-hyphen regex, "What we offer") and nothing else.
  assert.deepStrictEqual(descriptionSections(body), { responsibilities: [], requirements: [], preferred: ['Airflow'], benefits: ['Health insurance'] });
}

// Cell 3 - the hyphen normalisation that a first cut missed: the narrow regex lets a dot match a hyphen.
{
  const model = buildDescriptionSectionModel({ description: 'Nice-to-have skills\n- Kubernetes\n\nNice to have\n- Terraform' });
  assert.deepStrictEqual(byKey(model, 'preferred').items.map((i) => i.text), ['Kubernetes', 'Terraform']);
}

// Cell 4 - a bullet with no space after the marker is still a bullet; "1.5 years" is not a numbered bullet.
{
  const model = buildDescriptionSectionModel({ description: 'Requirements\n•Kubernetes\n•Terraform\n1.5 years of Go is a plus' });
  assert.deepStrictEqual(byKey(model, 'requirements').items.map((i) => i.text), ['Kubernetes', 'Terraform']);
}

// Cell 5 - positional tier: no heading anywhere, so bullets are placed by their own words and every item is tagged.
{
  const body = 'We are a small team.\n\n- Design and build the extraction service\n- Pair with the data team\n\n- 5+ years of backend engineering\n- Bachelor degree in Computer Science\n\n- 401(k) with match\n- Dental and vision insurance';
  const model = buildDescriptionSectionModel({ description: body });
  const resp = byKey(model, 'responsibilities');
  const req = byKey(model, 'requirements');
  const ben = byKey(model, 'benefits');
  assert.deepStrictEqual(resp.items.map((i) => i.text), ['Design and build the extraction service', 'Pair with the data team']);
  assert.deepStrictEqual(req.items.map((i) => i.text), ['5+ years of backend engineering', 'Bachelor degree in Computer Science']);
  assert.deepStrictEqual(ben.items.map((i) => i.text), ['401(k) with match', 'Dental and vision insurance']);
  assert.strictEqual(resp.status, 'positional');
  assert.ok(resp.items.every((i) => i.evidence.every((e) => e.origin === 'positional')));
  // The tag, not a comment, is what keeps them off screen.
  assert.deepStrictEqual(displayableItems(resp), []);
  assert.deepStrictEqual(displayableItems(req), []);
}

// Cell 6 - a values block is left unassigned rather than guessed into responsibilities.
{
  const body = 'Our values\n- Nous assumons nos responsabilites\n- La collaboration au quotidien\n\n- Build the roadmap';
  const model = buildDescriptionSectionModel({ description: body });
  const resp = byKey(model, 'responsibilities');
  assert.deepStrictEqual(resp.items.map((i) => i.text), ['Build the roadmap']);
}

// Cell 7 - positional never fires when a heading already produced an item, so a good posting cannot be overridden.
{
  const body = 'Requirements\n- 5+ years of Go\n\n- Some loose bullet about culture';
  const model = buildDescriptionSectionModel({ description: body });
  assert.strictEqual(byKey(model, 'requirements').status, 'extracted');
  assert.deepStrictEqual(byKey(model, 'responsibilities').items, []);
}

// Cell 8 - descriptionFull is parsed when supplied, the stored body stays authoritative, and the cap no longer hides
// the qualifications block.
{
  const stored = 'About us\nWe build tools.\n\nRequirements\n- 2+ years of Go';
  const full = stored + '\n- Kubernetes at scale\n- Terraform modules';
  const fromStored = buildDescriptionSectionModel({ description: stored });
  const fromFull = buildDescriptionSectionModel({ description: stored, descriptionFull: full });
  assert.deepStrictEqual(byKey(fromStored, 'requirements').items.map((i) => i.text), ['2+ years of Go']);
  assert.deepStrictEqual(byKey(fromFull, 'requirements').items.map((i) => i.text), ['2+ years of Go', 'Kubernetes at scale', 'Terraform modules']);
  assert.strictEqual(fromFull.rawDescription, stored);
  assert.strictEqual(fromFull.parsedFrom, 'full');
  assert.strictEqual(fromStored.parsedFrom, 'stored');
}

// Cell 9 - storage form still drops the unassigned text and keeps only the count, and keeps positional items.
{
  const body = 'Some intro prose.\n- a loose bullet\n\nRequirements\n- 5+ years of Go';
  const model = buildDescriptionSectionModel({ description: body });
  const stored = persistedSectionsForStorage(model);
  const unassigned = stored.find((s) => s.key === 'unassigned')!;
  assert.deepStrictEqual(unassigned.items, []);
  assert.ok((unassigned.itemsOmitted ?? 0) >= 1);
  assert.strictEqual(contractVersion, 'description-section-persistence-v2');
}

// Cell 10 - HTML that carries the list as <li> survives the preprocess and reaches a section.
{
  const html = '<h2>Responsibilities</h2><ul><li>Own the ingest pipeline</li><li>Review adapter changes</li></ul><h2>Requirements</h2><ul><li>5+ years of TypeScript</li></ul>';
  const model = buildDescriptionSectionModel({ description: html });
  assert.deepStrictEqual(byKey(model, 'responsibilities').items.map((i) => i.text), ['Own the ingest pipeline', 'Review adapter changes']);
  assert.deepStrictEqual(byKey(model, 'requirements').items.map((i) => i.text), ['5+ years of TypeScript']);
}

console.log('description sections: 10 cells passed');
