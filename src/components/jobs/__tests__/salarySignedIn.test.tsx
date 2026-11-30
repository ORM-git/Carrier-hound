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
const unsigned={...base,salary:''} as LiveJob;
afterEach(cleanup);
const sheet = { id: 'u1', email: 'a@b.test' } as any;
function detail(job: LiveJob, isPro: boolean, user: any) { return render(<JobDetailView job={job} candidate={null} user={user} isPro={isPro} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} />); }
function card(job: LiveJob, isPro: boolean, salaryVisible?: boolean) { return render(<JobCardContent job={job} index={0} isPro={isPro} salaryVisible={salaryVisible} isSaved={false} matchScore={null} cardZeroSkills={false} isRecent={false} postedRelative={null} companyPills={[]} locInfo={{ primary: job.location, extraCount: 0, all: [job.location] }} jobLevel='' formattedJobType='Full-time' getTagColorClass={() => ''} formatRelativeTime={() => ''} handleHideJob={() => {}} handleToggleApplied={() => {}} handleSaveJob={() => {}} handleSelectJob={() => {}} handleLockedAction={() => {}} />); }
it('card: signed-in Free sees the salary, other masks intact', () => {
  card(base, false, true);
  expect(screen.getAllByText('$100,000 - $200,000 /yr').length).toBeGreaterThan(0);
  expect(screen.queryByText('••••••••')).toBeNull();
  expect(screen.getAllByText('Verified Employer').length).toBeGreaterThan(0);
});
it('card: guest keeps the salary mask', () => {
  card(base, false, false);
  expect(screen.getAllByText('••••••••').length).toBeGreaterThan(0);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
});
it('card: default follows isPro (landing preview and Pro unchanged)', () => {
  card(base, true);
  expect(screen.getAllByText('$100,000 - $200,000 /yr').length).toBeGreaterThan(0);
  cleanup();
  card(base, false);
  expect(screen.getAllByText('••••••••').length).toBeGreaterThan(0);
});
it('card: missing salary keeps the empty state for every tier', () => {
  card(unsigned, false, true);
  expect(screen.getAllByText('Salary unlisted').length).toBeGreaterThan(0);
});
it('detail: signed-in Free sees the salary; guest keeps the mask; missing stays Not disclosed', () => {
  detail(base, false, sheet);
  expect(screen.getAllByText('$100,000 - $200,000 /yr').length).toBeGreaterThan(0);
  expect(screen.queryByText('••••••••')).toBeNull();
  cleanup();
  detail(base, false, null);
  expect(screen.getAllByText('••••••••').length).toBeGreaterThan(0);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  cleanup();
  detail(unsigned, false, sheet);
  expect(screen.getAllByText('Not disclosed').length).toBeGreaterThan(0);
});
