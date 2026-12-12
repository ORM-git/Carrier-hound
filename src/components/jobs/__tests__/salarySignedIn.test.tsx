// @vitest-environment jsdom
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import type {LiveJob} from '@/lib/jobs/service';
import JobDetailView from '@/components/jobs/JobDetailView';
import JobCardContent from '@/components/jobs/JobCardContent';

vi.mock('@/components/CookieNotice',()=>({useCookieNoticeHeight:()=>0}));
vi.mock('@/components/CompanyLogo',()=>({default:()=>null}));
vi.mock('@/components/jobs/JobAiToolsPanel',()=>({default:()=>null}));
const base={id:'sal',title:'Engineer',company:'Fixture',location:'Remote',remote:true,remoteScope:'remote',salary:'$100,000 - $200,000 /yr',salary_original:'$100,000 - $200,000 /yr',category:'engineering',country:'US',type:'Full-time',description:'',skills:[],applyUrl:'https://example.test',date:'',directSource:true} as LiveJob;
const unsigned={...base,salary:'',salary_original:''} as LiveJob;
afterEach(cleanup);
const sheet = { id: 'u1', email: 'a@b.test' } as any;
function detail(job: LiveJob, isPro: boolean, user: any) { return render(<JobDetailView job={job} candidate={null} user={user} isPro={isPro} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} />); }
function card(job: LiveJob, isPro: boolean, salaryVisible?: boolean) { return render(<JobCardContent job={job} index={0} isPro={isPro} salaryVisible={salaryVisible} isSaved={false} matchScore={null} cardZeroSkills={false} isRecent={false} postedRelative={null} companyPills={[]} locInfo={{ primary: job.location, extraCount: 0, all: [job.location] }} jobLevel='' formattedJobType='Full-time' getTagColorClass={() => ''} formatRelativeTime={() => ''} handleHideJob={() => {}} handleToggleApplied={() => {}} handleSaveJob={() => {}} handleSelectJob={() => {}} handleLockedAction={() => {}} />); }
// Owner, 5 Dec: the salary shows on cards and on the detail page for every audience, but only
// Pro sees the real value. Guest and Free get a blurred placeholder, and the real value never
// enters their DOM. (Reverses the 4 Dec hide-entirely rule.)
it('card: only Pro sees the real salary; guest and Free get a blurred placeholder', () => {
  card(base, false);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  cleanup();
  card(base, false, false);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  cleanup();
  card(base, true);
  expect(screen.getAllByText('$100,000 - $200,000 /yr').length).toBeGreaterThan(0);
  expect(screen.queryByLabelText('Salary locked')).toBeNull();
});
it('card: Pro with no salary gets the honest Not disclosed state; non-Pro still gets the placeholder', () => {
  card(unsigned, true);
  expect(screen.getAllByText('Not disclosed').length).toBeGreaterThan(0);
  cleanup();
  card(unsigned, false);
  expect(screen.queryByText('Not disclosed')).toBeNull();
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
});
it('detail: only Pro sees the real salary; non-Pro gets a blurred placeholder', () => {
  detail(base, false, sheet);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  cleanup();
  detail(base, false, null);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  cleanup();
  detail(base, true, sheet);
  expect(screen.getAllByText('$100,000 - $200,000 /yr').length).toBeGreaterThan(0);
  expect(screen.queryByLabelText('Salary locked')).toBeNull();
});
it('detail: Pro with no salary gets the honest Not disclosed state', () => {
  detail(unsigned, true, sheet);
  expect(screen.getAllByText('Not disclosed').length).toBeGreaterThan(0);
});
// Owner report 9 Dec: an India job with no salary printed "$ Unlisted", a dollar sign in front of
// "Unlisted". A currency symbol only belongs next to a real amount.
it('card: an unlisted salary prints no currency symbol, and says what the detail says', () => {
  const { container } = card(unsigned, true);
  // Owner, 12 Dec: one fact, one string. The card used to say "Unlisted" while the detail said "Not disclosed".
  expect(screen.getAllByText('Not disclosed').length).toBeGreaterThan(0);
  expect(screen.queryByText('Unlisted')).toBeNull();
  expect(container.querySelector('.lucide-dollar-sign')).toBeNull();
  cleanup();
  const locked = card(unsigned, false);
  expect(locked.container.querySelectorAll('.lucide-dollar-sign').length).toBeGreaterThan(0);
});
