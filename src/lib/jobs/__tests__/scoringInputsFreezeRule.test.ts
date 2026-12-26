/**
 * The freeze rule: what a derivation must hold before it is stored.
 *
 * A stored value WINS over the row's text - readScoringInputs short-circuits every later derivation - so a value that
 * says nothing is a claim ("this posting requires nothing") that no later body can correct. Measured 18 Dec: 0 of 6
 * real bodies said nothing, 10 of 12 snippet-shaped slices did, and the greenhouse board wave (1,749 per-city posts)
 * wrote a says-nothing value on every row it touched. Rule: a derivation that says nothing is not written, and a value
 * taken from a much shorter body may be derived once more when a materially longer body replaces it.
 */
import { describe, expect, it } from 'vitest';
import {
  bodyGrewMaterially,
  deriveScoringInputs,
  readScoringInputs,
  saysNothing,
  scoringInputsForIngestRow,
  scoringInputsForLateBody,
  SCORING_INPUTS_REDERIVE_MIN_GROWTH,
} from '../scoringInputs';

/** A real body that states no requirement at all: a per-city retail post, the shape the greenhouse wave wrote. */
const SAYS_NOTHING =
  'We are hiring a Store Associate for our Whitefield store in Bengaluru. Walk in for an interview any weekday between ' +
  '10am and 4pm. Bring a copy of your identification and your previous employer details. The role covers opening the ' +
  'store, assisting customers on the floor and keeping the shelves tidy through the day.';

/** States a requirement, evidences no skill we classify. */
const YEARS_ONLY =
  'This role calls for someone with at least 6 years of experience doing this kind of work in a comparable ' +
  'organisation. You will report to the site manager and work with the existing team on the daily schedule. ' +
  'Interviews are held on site during the week and the start date is flexible.';

/** Evidences skills, states no year count. */
const SKILLS_ONLY =
  'You will write Python and SQL every day, and work with the analytics team on their dashboards. The team is small, ' +
  'the hours are flexible and the office is a short walk from the metro station. We will train you on the rest of the ' +
  'stack over your first month.';

/** A long body of the same posting, for the re-derive cases. */
const LONG_BODY = `${SKILLS_ONLY} ${YEARS_ONLY} `.repeat(6).trim();

describe('a derivation that says nothing is never stored', () => {
  it('writes nothing at ingest for a real body that states no requirement', () => {
    // The precondition is asserted, not assumed: if the derivation ever starts saying something about this text, this
    // case must fail loudly rather than pass for the wrong reason.
    expect(saysNothing(deriveScoringInputs({ title: 'Store Associate', description: SAYS_NOTHING }))).toBe(true);
    expect(scoringInputsForIngestRow({ title: 'Store Associate', description: SAYS_NOTHING, category: 'other' }, 'other')).toEqual({});
  });

  it('writes nothing for a late body that states no requirement', () => {
    expect(saysNothing(deriveScoringInputs({ title: 'Store Associate', description: SAYS_NOTHING }))).toBe(true);
    expect(scoringInputsForLateBody(null, { title: 'Store Associate', description: SAYS_NOTHING, category: 'other' })).toEqual({});
  });

  it('still stores a year count with no skills, which is half the input and cannot be dropped', () => {
    const derived = deriveScoringInputs({ title: 'Site Supervisor', description: YEARS_ONLY });
    expect(derived.skills).toEqual([]);
    expect(derived.requiredYearsMin).toBe(6);
    expect(scoringInputsForIngestRow({ title: 'Site Supervisor', description: YEARS_ONLY, category: 'other' }, 'other').scoring_inputs?.requiredYearsMin).toBe(6);
  });

  it('still stores skills with no year count', () => {
    const derived = deriveScoringInputs({ title: 'Engineer', description: SKILLS_ONLY });
    expect(derived.requiredYearsMin).toBeNull();
    expect(derived.skills.length).toBeGreaterThan(0);
    expect(scoringInputsForIngestRow({ title: 'Engineer', description: SKILLS_ONLY, category: 'engineering' }, 'engineering').scoring_inputs?.skills.length).toBeGreaterThan(0);
  });
});

describe('a value records the body it came from, and only a materially longer body may replace it', () => {
  it('records the trimmed body length it derived from', () => {
    const derived = deriveScoringInputs({ title: 'Engineer', description: `  ${SKILLS_ONLY}  ` });
    expect(derived.from).toBe(SKILLS_ONLY.length);
  });

  it('derives again when the stored body was replaced by one at least twice as long', () => {
    const stored = { v: 1, skills: ['spreadsheets'], requiredYearsMin: null, from: 300 };
    expect(LONG_BODY.length).toBeGreaterThanOrEqual(600);
    const out = scoringInputsForLateBody(stored, { title: 'Engineer', description: LONG_BODY, category: 'engineering' });
    expect(out.scoring_inputs).toBeDefined();
    expect(out.scoring_inputs!.from).toBe(LONG_BODY.length);
    expect(out.scoring_inputs!.skills).not.toEqual(['spreadsheets']);
  });

  it('derives again for a body that grew by the floor, even when it did not double', () => {
    // 25 Dec 2026: the doubling requirement was a cost guard with a consequence nobody wanted - a description arriving
    // in pieces never moved the stored value, so the score could not fall when better evidence said the match was worse.
    const stored = { v: 1, skills: ['python'], requiredYearsMin: null, from: 1000 };
    // The value it reads back is the one the gate judges: a recorded length, not a remembered one.
    expect(readScoringInputs(stored)?.from).toBe(1000);
    expect(bodyGrewMaterially(1000, 1000 + SCORING_INPUTS_REDERIVE_MIN_GROWTH)).toBe(true);
    expect(bodyGrewMaterially(1000, 1000 + SCORING_INPUTS_REDERIVE_MIN_GROWTH - 1)).toBe(false);
  });

  it('uses growth alone as the gate, whatever the ratio', () => {
    // 40 -> 80 is a doubling and 40 characters of new text is not a materially longer body; 300 -> 599 is not a
    // doubling and 299 characters is.
    expect(bodyGrewMaterially(40, 80)).toBe(false);
    expect(bodyGrewMaterially(300, 600)).toBe(true);
    expect(bodyGrewMaterially(300, 599)).toBe(true);
  });

  it('derives once over a value that carries no provenance', () => {
    // Every value written before 18 Dec looks like this. Leaving it alone forever meant those rows could never improve
    // from a longer body; deriving once is bounded, because the value is written back with its `from`.
    const stored = { v: 1, skills: ['python'], requiredYearsMin: 4 };
    const out = scoringInputsForLateBody(stored, { title: 'Engineer', description: LONG_BODY, category: 'engineering' });
    expect(out.scoring_inputs).toBeDefined();
    expect(out.scoring_inputs!.from).toBe(LONG_BODY.length);
  });

  it('does not replace a value that states something with a longer body that states nothing', () => {
    const stored = { v: 1, skills: ['python'], requiredYearsMin: 4, from: 100 };
    expect(scoringInputsForLateBody(stored, { title: 'Store Associate', description: `${SAYS_NOTHING} ${SAYS_NOTHING}`, category: 'other' })).toEqual({});
  });

  it('reads back the provenance it wrote, and drops one that is not a length', () => {
    expect(readScoringInputs({ v: 1, skills: [], requiredYearsMin: null, from: 1234.7 })).toEqual({ v: 1, skills: [], requiredYearsMin: null, from: 1234 });
    expect(readScoringInputs({ v: 1, skills: [], requiredYearsMin: null, from: 'big' })).toEqual({ v: 1, skills: [], requiredYearsMin: null });
    expect(readScoringInputs({ v: 1, skills: [], requiredYearsMin: null })).toEqual({ v: 1, skills: [], requiredYearsMin: null });
  });
});
