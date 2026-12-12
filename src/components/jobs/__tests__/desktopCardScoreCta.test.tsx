// @vitest-environment jsdom
import React from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, render, screen} from '@testing-library/react';
import type {LiveJob} from '@/lib/jobs/service';
import JobCardContent from '@/components/jobs/JobCardContent';

vi.mock('@/components/CompanyLogo', () => ({default: () => null}));

afterEach(cleanup);

const job = {
  id: 'card-25', title: 'Product analyst', company: 'Fixture', location: 'Austin, TX', remote: false,
  remoteScope: null, salary: '', category: 'Other', country: 'US', type: 'Full-time', description: '',
  skills: [], applyUrl: 'https://example.test', date: '', directSource: true,
} as unknown as LiveJob;

function card(matchScore: number | null) {
  return render(
    <JobCardContent
      job={job} index={0} isPro={false} isSaved={false} matchScore={matchScore} cardZeroSkills={false}
      isRecent={false} postedRelative={null} companyPills={[]} locInfo={{primary: 'Austin, TX', extraCount: 0, all: ['Austin, TX']}}
      jobLevel='' formattedJobType='Full-time' getTagColorClass={() => ''} formatRelativeTime={() => ''}
      handleHideJob={() => {}} handleToggleApplied={() => {}} handleSaveJob={() => {}}
      handleSelectJob={() => {}} handleLockedAction={() => {}}
    />
  );
}

// Bug 25: on desktop a card with no score rendered a panel that read as empty - no score, no
// lock, no call to action - while the 390px layout showed a "+Score" pill for the same state.
describe('desktop card, no match score yet', () => {
  it('shows the same +Score affordance the phone layout shows, and it leads to the resume', () => {
    card(null);
    const cta = screen.getAllByTestId('desktop-card-score-cta');
    expect(cta.length).toBeGreaterThan(0);
    expect(cta[0].textContent).toBe('+Score');
    const link = cta[0].closest('a');
    expect(link?.getAttribute('href')).toBe('/resume');
  });

  it('replaces the empty panel instead of sitting inside it', () => {
    card(null);
    // The panel's copy was what made it read as an empty box; the pill replaces it.
    expect(screen.queryByText('Scored on your preferences.')).toBeNull();
    expect(screen.queryByText('MATCH SCORE')).toBeNull();
  });

  it('does not show it when the card has a score', () => {
    card(72);
    expect(screen.queryByTestId('desktop-card-score-cta')).toBeNull();
  });
});
