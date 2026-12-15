// @vitest-environment jsdom
// Backend lock flag (5 Dec): with the flag ON, non-paid rows arrive with location "" / salary ""
// and comp_masked true. The blurred placeholder must render from the plan OR the comp_masked flag,
// never from a field being present — so even a Pro-flagged client cannot unblur a masked row.
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import type {LiveJob} from '@/lib/jobs/service';
import JobDetailView from '@/components/jobs/JobDetailView';
import JobCardContent from '@/components/jobs/JobCardContent';

vi.mock('@/components/CookieNotice',()=>({useCookieNoticeHeight:()=>0}));
vi.mock('@/components/CompanyLogo',()=>({default:()=>null}));
vi.mock('@/components/jobs/JobAiToolsPanel',()=>({default:()=>null}));

const base={id:'cm1',title:'Engineer',company:'Fixture',location:'',remote:true,remoteScope:'remote',salary:'',category:'engineering',country:'US',type:'Full-time',description:'',skills:[],applyUrl:'https://example.test',date:'',directSource:true} as LiveJob;
const sheet = { id: 'u1', email: 'a@b.test' } as any;
afterEach(cleanup);
function card(job: LiveJob, isPro: boolean) { return render(<JobCardContent job={job} index={0} isPro={isPro} isSaved={false} matchScore={null} isRecent={false} postedRelative={null} companyPills={[]} getTagColorClass={() => ''} formatRelativeTime={() => ''} handleHideJob={() => {}} handleToggleApplied={() => {}} handleSaveJob={() => {}} handleSelectJob={() => {}} handleLockedAction={() => {}} />); }
function detail(job: LiveJob, isPro: boolean) { return render(<JobDetailView job={job} candidate={null} user={sheet} isPro={isPro} isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} />); }

it('card: a server-masked row blurs even when the client plan says Pro', () => {
  card({ ...base, comp_masked: true, salary: '$120k', location: 'Austin, TX' }, true);
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  expect(screen.queryByText('Austin, TX')).toBeNull();
  expect(screen.queryByText('$120k')).toBeNull();
});

it('card: unmasked Pro row keeps the real values (flag absent)', () => {
  card({ ...base, salary: '$120k', location: 'Austin, TX' }, true);
  expect(screen.queryByLabelText('Location locked')).toBeNull();
  expect(screen.queryByLabelText('Salary locked')).toBeNull();
  expect(screen.getAllByText('Austin, TX').length).toBeGreaterThan(0);
});

it('detail: a server-masked row stays locked even for a Pro client', () => {
  detail({ ...base, comp_masked: true, salary: '$120k', location: 'Austin, TX' }, true);
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  expect(screen.queryByText('Austin, TX')).toBeNull();
});

// Owner, 15 Dec, on his own Pro feed: a paid payload was drawn masked because the client's plan read had resolved
// Free. The server masks what it sends, so comp_masked === false is the server saying it opened this row. These two
// pin the direction in both senses, so a later edit cannot invert it with everything else green:
//   - a server-opened row is never re-locked by a client-side Free answer;
//   - an ABSENT comp_masked is not a server-opened row, so today's locked behaviour is unchanged.
it('card: a server-opened row (comp_masked false) is not re-masked by a client-side Free answer', () => {
  card({ ...base, comp_masked: false, salary: '$120k', location: 'Austin, TX', company: 'Novaspace' }, false);
  expect(screen.queryByLabelText('Location locked')).toBeNull();
  expect(screen.queryByLabelText('Salary locked')).toBeNull();
  expect(screen.getAllByText('Austin, TX').length).toBeGreaterThan(0);
  expect(screen.getAllByText('$120k').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Novaspace').length).toBeGreaterThan(0);
});

it('card: an absent comp_masked is not a server-opened row, so a Free client still sees the lock', () => {
  card({ ...base, salary: '$120k', location: 'Austin, TX' }, false);
  expect(screen.getAllByLabelText('Location locked').length).toBeGreaterThan(0);
  expect(screen.getAllByLabelText('Salary locked').length).toBeGreaterThan(0);
  expect(screen.queryByText('Austin, TX')).toBeNull();
});
