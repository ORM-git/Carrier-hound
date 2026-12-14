// @vitest-environment jsdom
import React from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import type {LiveJob} from '@/lib/jobs/service';
import JobCardContent from '@/components/jobs/JobCardContent';

vi.mock('@/components/CompanyLogo',()=>({default:()=>null}));

// Main, 14 Dec: the phone chip shows the city, because the whole postal line needs 183px in a 115px chip and was
// cut to "Ahmedabad, G...". The laptop card and the detail keep the full place.
const base={id:'city',title:'Social Media Executive',company:'Fixture',location:'Ahmedabad, Gujarat, India',country:'India',remote:false,remoteScope:'onsite',salary:'₹2,40,000 - ₹3,60,000 /yr',salary_original:null,category:'marketing',type:'Full-time',description:'',skills:[],applyUrl:'https://example.test',date:'',directSource:true,firstSeenAt:new Date().toISOString()} as unknown as LiveJob;

function card(job: LiveJob) {
  return render(<JobCardContent job={job} index={0} isPro isSaved={false} matchScore={null} isRecent={false} postedRelative={null} companyPills={[]} getTagColorClass={()=>''} formatRelativeTime={()=>''} handleHideJob={()=>{}} handleToggleApplied={()=>{}} handleSaveJob={()=>{}} handleSelectJob={()=>{}} handleLockedAction={()=>{}} />);
}

afterEach(cleanup);

it('the phone chip prints the city, and the full place is still on the card and in its title', () => {
  card(base);
  // The chip itself: city only, no state, no country.
  expect(screen.getAllByTitle('Ahmedabad, Gujarat, India').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Ahmedabad').length).toBeGreaterThan(0);
  // The laptop card keeps the whole place, so the two card layouts still print the same fact.
  expect(screen.getAllByText('Ahmedabad, Gujarat, India').length).toBeGreaterThan(0);
  expect(screen.queryByText(/Gujarat/)).not.toBeNull();
});

it('a row with no place still prints something: the country it carries', () => {
  card({ ...base, location: '', country: 'India' } as LiveJob);
  expect(screen.getAllByText('India').length).toBeGreaterThan(0);
});

it('a row with no place and no country prints Unlisted rather than a blank chip', () => {
  card({ ...base, location: '', country: '' } as LiveJob);
  expect(screen.getAllByText('Unlisted').length).toBeGreaterThan(0);
});

it('a row that lists a state first prints that first place, never a blank chip', () => {
  card({ ...base, location: 'Karnataka, India' } as LiveJob);
  expect(screen.getAllByText('Karnataka').length).toBeGreaterThan(0);
});
