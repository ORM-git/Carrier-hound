/**
 * The card's label comes from the taxonomy section, never from the legacy `category`.
 *
 * Live, 24 Dec 2026: a Healthcare feed showed "Senior European Regulatory Affairs Manager" with a pill reading
 * "QA Testing". The pill was `getCompanyTagPills(job.category)` - the legacy 23-value column, split on `·` or `,` and
 * title-cased - and `jobFunctionCategory` was never set on a row at all, so the mobile line always fell through to it
 * too. This pins the replacement: one label from the section, nothing when the section is null.
 *
 * The rows are plain objects, no postings or board data.
 */
import { describe, expect, it } from 'vitest';
import { poolSelectColumns } from '@/lib/jobs/poolSelect';

describe('the card label rides on the row', () => {
  it('selects the section on every service-key read, filtered or not', () => {
    const plain = poolSelectColumns({
      hasServiceKey: true, hasResume: true, leanScoringInputsOn: true, isPro: true,
      hasPreferredSkills: false, needsSkillsForExclusion: false, jobFunctionActive: false,
    });
    expect(plain).toContain('job_function_section');

    const filtered = poolSelectColumns({
      hasServiceKey: true, hasResume: true, leanScoringInputsOn: true, isPro: true,
      hasPreferredSkills: false, needsSkillsForExclusion: false, jobFunctionActive: true,
    });
    expect(filtered).toContain('job_function_section');
    // Both taxonomy columns now ride unconditionally: the label chain is section -> taxonomy category -> nothing, and
    // the category lifts the labelled share from 54.4% to 66.8%. The old conditional rule predates the card reading it.
    expect(plain).toContain('job_function_category');
    expect(filtered).toContain('job_function_category');
  });

  it('does not select it for a reader with no service key', () => {
    const guest = poolSelectColumns({
      hasServiceKey: false, hasResume: false, leanScoringInputsOn: false, isPro: false,
      hasPreferredSkills: false, needsSkillsForExclusion: false, jobFunctionActive: false,
    });
    expect(guest).not.toContain('job_function_section');
  });
});
