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
const base={id:'dedup',title:'Engineer',company:'Fixture',location:'Remote',remote:true,remoteScope:'remote',salary:'',category:'engineering',country:'US',type:'Full-time',description:'',skills:[],applyUrl:'https://example.test',date:'',directSource:true} as LiveJob;
afterEach(cleanup);
const sheet = { id: 'u1', email: 'a@b.test' } as any;
function detail(job: LiveJob, isPro: boolean, user: any) { return render(<JobDetailView job={job} candidate={null} user={user} isPro={isPro} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} />); }
function card(job: LiveJob, isPro: boolean, locationVisible?: boolean, extraCount = 0) { return render(<JobCardContent job={job} index={0} isPro={isPro} locationVisible={locationVisible} isSaved={false} matchScore={null} cardZeroSkills={false} isRecent={false} postedRelative={null} companyPills={[]} locInfo={{ primary: job.location, extraCount, all: [job.location, 'London'] }} jobLevel='' formattedJobType='Full-time' getTagColorClass={() => ''} formatRelativeTime={() => ''} handleHideJob={() => {}} handleToggleApplied={() => {}} handleSaveJob={() => {}} handleSelectJob={() => {}} handleLockedAction={() => {}} />); }
const job = { ...base, location: 'Austin, TX' } as LiveJob;
// Owner, 5 Dec: the location shows on cards and on the detail page for every audience, but only
// Pro sees the real value. Guest and Free get a blurred placeholder, and the real value never
// enters their DOM. (Reverses the 4 Dec hide-entirely rule.)
it('card: only Pro sees the real location; guest and Free get a blurred placeholder', () => {
  card(job, false);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  cleanup();
  card(job, false, false);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  cleanup();
  card(job, true);
  expect(screen.getAllByText('Austin, TX').length).toBeGreaterThan(0);
  expect(screen.queryByLabelText('Location locked')).toBeNull();
});
it('card: company stays masked for non-Pro while location is blurred', () => {
  card(job, false, false, 2);
  expect(screen.getAllByText('Verified Employer').length).toBeGreaterThan(0);
  expect(screen.queryByText('Fixture')).toBeNull();
  expect(screen.queryByText('Austin, TX')).toBeNull();
});
it('detail: only Pro sees the real location; guest and Free get a blurred placeholder', () => {
  detail(job, false, sheet);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  cleanup();
  detail(job, false, null);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  cleanup();
  detail(job, true, sheet);
  expect(screen.getAllByText('Austin, TX').length).toBeGreaterThan(0);
  expect(screen.queryByLabelText('Location locked')).toBeNull();
});
it('detail: employer stays masked for non-Pro while location is blurred', () => {
  detail(job, false, sheet);
  expect(screen.queryByText('Fixture')).toBeNull();
});
