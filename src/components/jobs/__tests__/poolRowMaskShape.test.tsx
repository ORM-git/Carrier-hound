// @vitest-environment jsdom
// Owner, 19 Dec 2026, live walk on build 460578e642e9: a masked card on the default /jobs page read
// "Remote" in the place slot and "Unlisted" in the pay slot, with no blur anywhere on the card - the pool mapper's
// substitutes presented as facts, which is exactly what he objected to. The cause was the pool mapper stamping every
// row `comp_masked: false`, the value the card reads as "the server opened this row for you".
//
// This pins the card side of the fix with the shape the live pool actually serves: a row that carries NO comp_masked
// key at all (jobs_public has no such column), for a Free reader, must blur both slots. And it holds the other side:
// a row the server really did open still reads.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { LiveJob } from '@/lib/jobs/service';
import JobCardContent from '@/components/jobs/JobCardContent';
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

vi.mock('@/components/CookieNotice', () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock('@/components/CompanyLogo', () => ({ default: () => null }));
vi.mock('@/components/jobs/JobAiToolsPanel', () => ({ default: () => null }));

/** Exactly the shape the pool path builds from a jobs_public row: no comp_masked key, blanked place, no pay. */
const poolRow = {
  id: 'cm-pool-1',
  title: 'Director, Customer Onboarding',
  company: MASKED_COMPANY_PLACEHOLDER,
  location: 'Remote',
  remote: true,
  salary: '',
  category: 'other',
  country: 'IL',
  type: 'Full-time',
  description: '',
  skills: [],
  applyUrl: '',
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
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      locationVisible={false}
      salaryVisible={false}
      {...props}
    />,
  );
}

afterEach(cleanup);

describe('a pool row that carries no mask flag', () => {
  it('blurs the place and the pay instead of printing the mapper substitutes', () => {
    const { container } = card(poolRow);
    // The page's own demoUnlocked clause is `!isPro && job.comp_masked === false`; with no flag on the row that is
    // false, which is the whole point - a row nobody opened must not be treated as opened.
    expect((poolRow as any).comp_masked).toBeUndefined();
    expect(container.querySelectorAll('[aria-label="Location locked"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[aria-label="Salary locked"]').length).toBeGreaterThan(0);
    // And the substitutes are not in the DOM as text at all: the place cell holds the placeholder, and no cell reads
    // "Unlisted". (The work-model cell legitimately reads "Remote" - that is the row's own work model, not the place.)
    const grid = container.querySelector('[data-testid="card-facts-desktop"]') as HTMLElement;
    const placeCell = grid.querySelector('.col-start-1.row-start-1') as HTMLElement;
    expect(placeCell.textContent || '').not.toContain('Remote');
    expect(grid.textContent || '').not.toContain('Unlisted');
  });

  it('a row the server opened still reads its place and its pay', () => {
    const opened = { ...poolRow, comp_masked: false } as LiveJob;
    const { container } = card(opened, { demoUnlocked: true });
    expect(container.querySelectorAll('[aria-label="Location locked"]').length).toBe(0);
    expect(container.querySelectorAll('[aria-label="Salary locked"]').length).toBe(0);
  });
});
