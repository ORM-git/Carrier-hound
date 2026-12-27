import { describe, expect, it } from 'vitest';
import { SCORING_INPUTS_MIN_BODY, SCORING_INPUTS_VERSION, scoringInputsForIngestRow } from '../scoringInputs';

/**
 * The ingest wrote an empty derivation onto every row whose adapter carried no body, and a stored value wins over the
 * row's text - so those rows were frozen at "no requirement stated" and would stay frozen after the body arrived.
 * 7,013 rows got one in a single night before this gate existed.
 */
describe('scoring_inputs at ingest', () => {
  it('writes nothing when the payload carries no body', () => {
    expect(scoringInputsForIngestRow({ title: 'Optometrist', description: null, category: 'healthcare' }, 'healthcare')).toEqual({});
    expect(scoringInputsForIngestRow({ title: 'Optometrist', description: '   ', category: 'healthcare' }, 'healthcare')).toEqual({});
  });

  it('writes nothing for a stub body, and the boundary is the one the backfill uses', () => {
    const stub = 'a'.repeat(SCORING_INPUTS_MIN_BODY - 1);
    expect(scoringInputsForIngestRow({ title: 'X', description: stub, category: 'other' }, 'other')).toEqual({});
  });

  it('writes the value for a real body, and it carries the version', () => {
    const body =
      'Applicants need 5+ years of experience building Python services, SQL pipelines and AWS infrastructure.';
    const out = scoringInputsForIngestRow({ title: 'Backend Engineer', description: body, category: 'engineering' }, 'engineering');
    expect(out.scoring_inputs).toBeDefined();
    expect(out.scoring_inputs!.v).toBe(SCORING_INPUTS_VERSION);
    expect(Array.isArray(out.scoring_inputs!.skills)).toBe(true);
    expect(out.scoring_inputs!.requiredYearsMin).toBe(5);
  });
});
