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
// Owner, 4 Dec: the salary is hidden on cards and on the detail page for every audience.
it('card: salary never renders for guest, Free or Pro', () => {
  card(base, false, true);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  expect(screen.queryByText('\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022')).toBeNull();
  cleanup();
  card(base, true);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
});
it('card: missing salary shows no empty state either', () => {
  card(unsigned, false, true);
  expect(screen.queryByText('Salary unlisted')).toBeNull();
});
it('detail: salary never renders for guest, Free or Pro, listed or not', () => {
  detail(base, false, sheet);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  expect(screen.queryByText('\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022')).toBeNull();
  cleanup();
  detail(base, true, sheet);
  expect(screen.queryByText('$100,000 - $200,000 /yr')).toBeNull();
  cleanup();
  detail(unsigned, false, sheet);
  expect(screen.queryByText('Not disclosed')).toBeNull();
});
