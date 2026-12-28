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

function card(job: LiveJob, onLocked = vi.fn(), signedIn = true) {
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
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={onLocked}
      signedIn={signedIn}
    />
  );
  return onLocked;
}

// Live, 21 Dec 2026: the deadline answer carries apply_url on the five rows it opens (#3076), but the card answered
// every non-Pro Apply with the paywall - so an open card offered to apply and then asked for money, and the reader's
// only way on was the detail page they cannot open. That is why an open row got its own apply branch.
//
// Owner, 25 Dec 2026, on the launch-path walk: the branch then gave the apply away. On a signed-in Free session all
// five open cards' Apply was a plain link to the employer's own ATS (medhavi.keka.com, comeet, lever, greenhouse),
// while the card body correctly opened /pricing?next=/jobs?id=... So the open row's apply now goes where the card body
// goes: /pricing?next=/jobs?id=<id> for a reader with a session, /signup carrying the same target for a guest. The row
// stays open - the reader still reads the job - and Pro keeps the employer link, because the paywall is not its
// question. A guest is not exempt: logging out would take the same five cards, so an employer link there is still the
// job without an account (owner, 25 Dec, via main: "band kardo").
it('a signed-in Free reader applies through the payment screen, not the employer site', () => {
  const onLocked = card(openRow, vi.fn(), true);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  const paywall = screen.getAllByTestId('card-open-apply-paywall');
  expect(paywall.length).toBeGreaterThan(0);
  fireEvent.click(paywall[0]);
  // The third argument is the card-apply marker (branch card-apply-measured): a card's locked Apply now says where it
  // came from, so the arrival can report it. The destination assertions above are unchanged.
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1', 'card_apply');
});

it('a guest takes the same path, and the employer destination is gone', () => {
  // The guest is not a customer, but the link was still the job without an account: logging out took the same five
  // open cards. handleLockedAction sends a guest to /signup with the job as the return target.
  const onLocked = card(openRow, vi.fn(), false);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  const paywall = screen.getAllByTestId('card-open-apply-paywall');
  expect(paywall.length).toBeGreaterThan(0);
  fireEvent.click(paywall[0]);
  // The third argument is the card-apply marker (branch card-apply-measured): a card's locked Apply now says where it
  // came from, so the arrival can report it. The destination assertions above are unchanged.
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1', 'card_apply');
});

it('a masked card carrying a destination still renders no link and keeps the locked action', () => {
  const onLocked = card(maskedRowWithUrl);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  expect(screen.queryAllByTestId('card-open-apply-paywall').length).toBe(0);
  fireEvent.click(screen.getAllByText('Apply')[0]);
  // The third argument is the card-apply marker (branch card-apply-measured): a card's locked Apply now says where it
  // came from, so the arrival can report it. The destination assertions above are unchanged.
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1', 'card_apply');
});

it('a masked card carries no destination and keeps the locked action', () => {
  const onLocked = card(maskedRow);
  expect(screen.queryAllByTestId('card-open-apply').length).toBe(0);
  const apply = screen.getAllByText('Apply')[0];
  fireEvent.click(apply);
  // The third argument is the card-apply marker (branch card-apply-measured): a card's locked Apply now says where it
  // came from, so the arrival can report it. The destination assertions above are unchanged.
  expect(onLocked).toHaveBeenCalledWith(expect.anything(), 'open-1', 'card_apply');
});
