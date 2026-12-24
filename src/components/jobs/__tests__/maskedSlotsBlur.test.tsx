// @vitest-environment jsdom
// Owner, 19 Dec 2026 (via Main), on a screenshot of three different postings for one role in three cities that
// rendered as three identical cards: the location slot was EMPTY, so a withheld place read as "this posting states
// no place". His rule since 5 Dec is a blur rule, not a hide rule - a value the reader may not read is blurred in
// its slot, the way the company name already is, never removed and never replaced by a fallback word.
//
// These pin the two ways the slots used to go blank or read as something else:
//   1. the plan answer not in yet (planUnknown): both slots used to be omitted outright;
//   2. a pool row whose location the view blanked and whose salary is null: the row carries the work-model token
//      as its "location" and no salary, so an open slot printed "Remote (Worldwide)" and "Unlisted" instead of a
//      withheld value. A masked card must blur both, whatever the row's own fallbacks say.
import React from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {cleanup, render, screen} from '@testing-library/react';
import type {LiveJob} from '@/lib/jobs/service';
import JobCardContent from '@/components/jobs/JobCardContent';

vi.mock('@/components/CookieNotice', () => ({useCookieNoticeHeight: () => 0}));
vi.mock('@/components/CompanyLogo', () => ({default: () => null}));
vi.mock('@/components/jobs/JobAiToolsPanel', () => ({default: () => null}));

// Exactly the shape the browser pool path builds from a jobs_public row for a non-paying reader: the view blanks
// location and salary, and the mapper fills the place with the work-model token (src/lib/jobs/service.ts).
const poolRow = {
  id: 'cm1',
  title: 'Stellvertretende Filialeitung - gerne Quereinsteiger (m/w/d)',
  company: 'Verified Employer',
  location: 'Remote (Worldwide)',
  remote: true,
  remoteScope: 'remote',
  salary: '',
  category: 'other',
  country: 'Germany',
  type: 'Full-time',
  description: '',
  skills: [],
  applyUrl: '#',
  date: '',
  directSource: true,
} as LiveJob;

function card(job: LiveJob, props: Partial<React.ComponentProps<typeof JobCardContent>> = {}) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={false}
      isSaved={false}
      matchScore={68}
      isRecent={false}
      postedRelative={'1 hour ago'}
      companyPills={[]}
      getTagColorClass={() => ''}
      formatRelativeTime={() => '1 hour ago'}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      {...props}
    />,
  );
}

/** The two fact grids the card draws: desktop and phone. Both must carry the slot. */
function factGrids(container: HTMLElement): HTMLElement[] {
  return [
    container.querySelector('[data-testid="card-facts-desktop"]'),
    container.querySelector('[data-testid="mobile-card-facts"]'),
  ].filter(Boolean) as HTMLElement[];
}

afterEach(cleanup);

describe('a card that withholds the place and the pay', () => {
  it('plan not read yet: both slots draw the blurred placeholder instead of two empty cells', () => {
    const {container} = card(poolRow, {planUnknown: true, locationVisible: false, salaryVisible: false});
    const grids = factGrids(container);
    expect(grids).toHaveLength(2);
    for (const grid of grids) {
      expect(grid.querySelectorAll('[aria-label="Location locked"]')).toHaveLength(1);
      expect(grid.querySelectorAll('[aria-label="Salary locked"]')).toHaveLength(1);
    }
    // The fallback words must not stand in for the withheld values. Scoped to the two withheld slots rather than the
    // whole screen: the experience slot legitimately reads "Unlisted" for a posting that states no years (23 Dec 2026),
    // so a screen-wide text query now matches a cell this case is not about.
    const withheld = container.querySelectorAll('[aria-label="Location locked"], [aria-label="Salary locked"]');
    expect(withheld.length).toBeGreaterThan(0);
    withheld.forEach((el) => expect(el.textContent || '').not.toContain('Unlisted'));
    expect(screen.queryByText('Remote (Worldwide)')).toBeNull();
  });

  it('a server-masked row with no values at all still draws both placeholders', () => {
    const {container} = card({...poolRow, location: '', salary: '', comp_masked: true});
    for (const grid of factGrids(container)) {
      expect(grid.querySelectorAll('[aria-label="Location locked"]')).toHaveLength(1);
      expect(grid.querySelectorAll('[aria-label="Salary locked"]')).toHaveLength(1);
    }
  });

  it('a Free reader on a row that does carry values still blurs them', () => {
    const {container} = card({...poolRow, location: 'Halle (Saale)', salary: 'EUR 60,000'});
    for (const grid of factGrids(container)) {
      expect(grid.querySelectorAll('[aria-label="Location locked"]')).toHaveLength(1);
      expect(grid.querySelectorAll('[aria-label="Salary locked"]')).toHaveLength(1);
    }
    expect(screen.queryByText('Halle (Saale)')).toBeNull();
    expect(screen.queryByText('EUR 60,000')).toBeNull();
  });

  it('Pro keeps the real place and pay, and a genuinely unknown pay still reads Unlisted', () => {
    const {container} = card({...poolRow, location: 'Halle (Saale)'}, {isPro: true, locationVisible: true, salaryVisible: true});
    for (const grid of factGrids(container)) {
      expect(grid.querySelectorAll('[aria-label="Location locked"]')).toHaveLength(0);
      expect(grid.querySelectorAll('[aria-label="Salary locked"]')).toHaveLength(0);
    }
    expect(screen.getAllByText('Halle (Saale)').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Unlisted').length).toBeGreaterThan(0);
  });
});
