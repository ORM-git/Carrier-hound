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
// The card reads two things and they are the same rule: the server's own open marker (comp_masked === false, which is
// what the mask that blanks the field sets) and the destination itself. Only a row the server opened carries either.
const openRow = { ...base, comp_masked: false, applyUrl: 'https://employer.test/jobs/1' } as LiveJob;
const maskedRow = { ...base, comp_masked: true, applyUrl: '' } as LiveJob;
// A masked row that somehow arrives carrying a destination: the card must not render it. The server blanks the field at
// the same mask that sets the flag, so this is the shape a fixture or a future payload mistake would take.
const maskedRowWithUrl = { ...base, comp_masked: true, applyUrl: 'https://employer.test/jobs/9' } as LiveJob;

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

it('a masked card carrying a destination still renders no link and keeps the locked action', () => {
  const onLocked = card(maskedRowWithUrl);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  fireEvent.click(screen.getAllByText('Apply')[0]);
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1');
});

it('a masked card carries no destination and keeps the locked action', () => {
  const onLocked = card(maskedRow);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  const apply = screen.getAllByText('Apply')[0];
  fireEvent.click(apply);
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1');
});
