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
// Owner, 4 Dec: the location text is hidden on cards and on the detail page for every audience.
it('card: location never renders for guest, Free or Pro', () => {
  card(job, false, true, 2);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('Location locked')).toBeNull();
  expect(screen.queryByText('Location unlisted')).toBeNull();
  cleanup();
  card(job, false, false);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('Location locked')).toBeNull();
  cleanup();
  card(job, true);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('Location locked')).toBeNull();
});
it('card: company stays masked for non-Pro while location is hidden', () => {
  card(job, false, true, 2);
  expect(screen.getAllByText('Verified Employer').length).toBeGreaterThan(0);
  expect(screen.queryByText('Fixture')).toBeNull();
});
it('detail: location never renders for guest, Free or Pro', () => {
  detail(job, false, sheet);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('Location locked')).toBeNull();
  cleanup();
  detail(job, false, null);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('Location locked')).toBeNull();
  cleanup();
  detail(job, true, sheet);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('Location locked')).toBeNull();
});
it('detail: employer stays masked for non-Pro while location is hidden', () => {
  detail(job, false, sheet);
  expect(screen.queryByText('Fixture')).toBeNull();
});
