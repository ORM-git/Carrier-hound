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

// Owner, 23 Dec 2026, from a screenshot of the signed-in Free feed: "tapping Apply on any job card must go to /pricing.
// Every card in the list." That reverses the 21 Dec rule below this line, which let the five rows the server opens
// apply straight from the card: the card now never draws an employer destination for a reader who has not paid, whatever
// the row carries. The job id still travels, so the paywall returns the reader to the same job.
it('a non-Pro card applies through the paywall even when its row carries its own destination', () => {
  const onLocked = card(openRow);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  fireEvent.click(screen.getAllByText('Apply')[0]);
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1');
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
