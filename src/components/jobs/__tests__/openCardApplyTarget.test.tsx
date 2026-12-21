// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { LiveJob } from '@/lib/jobs/service';
import JobCardContent from '@/components/jobs/JobCardContent';

vi.mock('@/components/CookieNotice', () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock('@/components/CompanyLogo', () => ({ default: () => null }));
vi.mock('@/components/jobs/JobAiToolsPanel', () => ({ default: () => null }));

const base = {
  id: 'open-1', title: 'Engineer', company: 'Fixture', location: 'Remote', remote: true, remoteScope: 'remote',
  category: 'engineering', country: 'US', type: 'Full-time', description: '', skills: [], date: '', directSource: true,
} as unknown as LiveJob;
// Only a row the deadline answer decided to open carries this (deadlineFallback.ts blanks it for masked rows).
const openRow = { ...base, applyUrl: 'https://employer.test/jobs/1' } as LiveJob;
const maskedRow = { ...base, applyUrl: '' } as LiveJob;

afterEach(cleanup);

function card(job: LiveJob, onLocked = vi.fn()) {
  render(
    <JobCardContent
      job={job}
      index={0}
      isPro={false}
      isSaved={false}
      matchScore={null}
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ''}
      formatRelativeTime={() => ''}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={onLocked}
    />
  );
  return onLocked;
}

// Live, 21 Dec 2026: the deadline answer carries apply_url on the five rows it opens (#3076), but the card answered
// every non-Pro Apply with the paywall - so an open card offered to apply and then asked for money, and the reader's
// only way on was the detail page they cannot open.
it('a non-Pro card whose row carries its own destination applies from the card', () => {
  const onLocked = card(openRow);
  const links = screen.getAllByTestId('card-open-apply');
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(link.getAttribute('href')).toBe('https://employer.test/jobs/1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel') || '').toContain('noopener');
  }
  fireEvent.click(links[0]);
  expect(onLocked).not.toHaveBeenCalled();
});

it('a masked card carries no destination and keeps the locked action', () => {
  const onLocked = card(maskedRow);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  const apply = screen.getAllByText('Apply')[0];
  fireEvent.click(apply);
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1');
});
