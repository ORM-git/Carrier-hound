// @vitest-environment jsdom
import React from 'react';
import {readFileSync} from 'fs';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const h=vi.hoisted(()=>({profile:null as any,push:vi.fn(),replace:vi.fn(),pro:true,user:{id:'u'} as any,extract:vi.fn(),parse:vi.fn(),save:vi.fn()}));
vi.mock('next/navigation',()=>{const router={push:h.push,replace:h.replace};return {useRouter:()=>router};});
vi.mock('next/link',()=>({default:({href,children,prefetch,...p}:any)=><a href={href} {...p}>{children}</a>}));
vi.mock('@/components/billing/ProUpgradeScreen',()=>({default:({subtitle}:any)=><p>{subtitle}</p>}));
vi.mock('@/components/shell/LoggedInAppShell',()=>({default:({children}:any)=><div>{children}</div>}));
vi.mock('@/lib/ai/groq',()=>({getGroqApiKey:()=>null,extractResumeFactsWithGroq:vi.fn()}));
vi.mock('@/lib/auth/session',()=>({getAuthUser:async()=>h.user}));
vi.mock('@/lib/billing/subscription',()=>({getProAccessStatus:async()=>({isPro:h.pro,isDefinitive:true})}));
vi.mock('@/lib/resume/storage',()=>({getCandidateProfile:async()=>h.profile,deleteCandidateProfile:vi.fn(),saveCandidateProfileLocally:vi.fn(),saveCandidateProfileToSupabase:h.save}));
vi.mock('@/lib/resume/parser',async()=>({...await vi.importActual<any>('@/lib/resume/parser'),extractTextFromFile:h.extract,parseResumeText:h.parse}));
import ResumePage from '@/app/resume/page';
import Upload from '../ResumeUploadAndConfirm';
import Manual from '@/app/resume/manual/page';
const empty={name:'',email:'',phone:'',headline:'',skills:[],experience:[],education:[],certifications:[],updatedAt:'2026-11-25'};
beforeEach(()=>{h.profile=null;h.pro=true;h.user={id:'u'};h.push.mockReset();h.replace.mockReset();h.extract.mockReset();h.parse.mockReset();h.save.mockReset();HTMLElement.prototype.scrollIntoView=vi.fn();});
afterEach(cleanup);
describe('an unconfirmed upload cannot be lost without a word',()=>{
 const leave=()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;};
 it('asks before the page unloads while the parse is unconfirmed',async({onTestFinished})=>{
  const added=vi.spyOn(window,'addEventListener');
  onTestFinished(()=>added.mockRestore());
  h.extract.mockResolvedValue('Resume text with enough content for a real extraction to proceed successfully');
  h.parse.mockReturnValue({profile:{...empty,name:'Real Test'}});
  render(<Upload selectedFile={new File(['resume'],'resume.txt',{type:'text/plain'})} reviewOnly isPro/>);
  await screen.findByText('Review resume details');
  // The text and the listener land at different times: a passive effect arms it, and a busy runner flushes that late.
  await waitFor(()=>expect(added.mock.calls.some(([type])=>type==='beforeunload'),'the review screen registered no beforeunload listener').toBe(true));
  expect(leave()).toBe(true);
 });
 it('does not ask once the reader has saved',async({onTestFinished})=>{
  const added=vi.spyOn(window,'addEventListener');
  const removed=vi.spyOn(window,'removeEventListener');
  onTestFinished(()=>{added.mockRestore();removed.mockRestore();});
  h.extract.mockResolvedValue('Resume text with enough content for a real extraction to proceed successfully');
  h.parse.mockReturnValue({profile:{...empty,name:'Real Test'}});
  render(<Upload selectedFile={new File(['resume'],'resume.txt',{type:'text/plain'})} reviewOnly isPro/>);
  await screen.findByText('Review resume details');
  // Not asking means nothing unless the screen was asking before: with no guard at all, leave() is false here too.
  await waitFor(()=>expect(added.mock.calls.some(([type])=>type==='beforeunload'),'the review screen registered no beforeunload listener').toBe(true));
  const guard=added.mock.calls.find(([type])=>type==='beforeunload')![1];
  expect(leave()).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:/Confirm & save/}));
  await waitFor(()=>expect(h.save).toHaveBeenCalled());
  // The save resolves before the effect's cleanup runs, so wait for the cleanup - and for that same listener, because
  // removeEventListener is called happily for one that was never added.
  await waitFor(()=>expect(removed.mock.calls.some(([type,listener])=>type==='beforeunload'&&listener===guard),'saving did not remove the beforeunload listener').toBe(true));
  expect(leave()).toBe(false);
 });
});
describe('direct resume flow',()=>{
 it('offers exactly upload and manual; first upload click opens native input without a dialog',async()=>{render(<ResumePage/>);const btn=await screen.findByRole('button',{name:'Upload resume'});const input=screen.getByLabelText('Choose resume file') as HTMLInputElement;const click=vi.spyOn(input,'click');fireEvent.click(btn);expect(click).toHaveBeenCalledTimes(1);expect(screen.queryByRole('dialog')).toBeNull();expect(screen.queryByText(/Sample Resume/)).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Fill manually'}));expect(h.push).toHaveBeenCalledWith('/resume/manual');});
 it('does not parse or create confirmation when chooser is cancelled',async()=>{render(<ResumePage/>);await screen.findByRole('button',{name:'Upload resume'});fireEvent.change(screen.getByLabelText('Choose resume file'),{target:{files:[]}});expect(h.extract).not.toHaveBeenCalled();expect(screen.queryByRole('region',{name:'Review uploaded resume'})).toBeNull();});
 it('validates selected files before parsing or saving',async()=>{render(<Upload selectedFile={new File(['x'],'bad.exe',{type:'application/octet-stream'})} reviewOnly isPro/>);expect(await screen.findByRole('alert')).toBeTruthy();expect(h.extract).not.toHaveBeenCalled();expect(h.save).not.toHaveBeenCalled();});
 it('parses once then shows confirmation inline, never saves automatically',async()=>{h.extract.mockResolvedValue('Resume text with enough content for a real extraction to proceed successfully');h.parse.mockReturnValue({profile:{...empty,name:'Real Test'}});render(<Upload selectedFile={new File(['resume'],'resume.txt',{type:'text/plain'})} reviewOnly isPro/>);expect(await screen.findByText('Review resume details')).toBeTruthy();expect(h.extract).toHaveBeenCalledTimes(1);expect(h.save).not.toHaveBeenCalled();expect(screen.queryByText('Upload Your Resume')).toBeNull();});
 it('manual page opens all detail sections without sample or upload screen; added fields start blank',async()=>{render(<Manual/>);await screen.findByRole('button',{name:'Confirm & save'});expect(screen.getAllByRole('heading',{name:'Resume details'})).toHaveLength(1);expect(screen.queryByText('Review resume details')).toBeNull();expect(screen.queryByText('Upload Your Resume')).toBeNull();fireEvent.click(screen.getByRole('button',{name:/Add Position/}));expect(screen.getByPlaceholderText('Company Name').getAttribute('value')).toBe('');expect(screen.queryByDisplayValue('Software Engineer')).toBeNull();expect(h.save).not.toHaveBeenCalled();});
 // Rewritten 29 Dec 2026 (owner: "resume section ko lock kardo"). This cell used to assert the opposite - that a Free
 // reader got the upload and manual entry with no upgrade wall. The page is Pro now, so a Free reader is handed to the
 // pricing page with /resume as the way back. The manual entry route itself is unchanged and the cell below still
 // covers it, which is why this one now asserts the redirect rather than being deleted.
 it('a Free signed-in reader is sent to the pricing page instead of the resume page',async()=>{h.pro=false;render(<ResumePage/>);await waitFor(()=>expect(h.replace).toHaveBeenCalledWith('/pricing?next=%2Fresume&from=resume'));expect(screen.queryByRole('button',{name:'Upload resume'})).toBeNull();});
 // Rewritten 29 Dec 2026, with the resume page's own Free cell: the manual route is gated by the same rule now, so a
 // Free reader is sent to pricing instead of getting manual entry. An unknown plan still draws the page (fail open).
 it('a Free signed-in reader is sent to the pricing page instead of manual resume entry',async()=>{h.pro=false;render(<Manual/>);await waitFor(()=>expect(h.replace).toHaveBeenCalledWith('/pricing?next=%2Fresume%2Fmanual&from=resume'));expect(screen.queryByRole('button',{name:'Confirm & save'})).toBeNull();});
 it('signed-out visitors are sent to login from both pages',async()=>{h.user=null;render(<ResumePage/>);await waitFor(()=>expect(h.replace).toHaveBeenCalledWith('/login?returnTo=/resume'));cleanup();h.replace.mockReset();render(<Manual/>);await waitFor(()=>expect(h.replace).toHaveBeenCalledWith('/login?returnTo=/resume/manual'));});
 it('the Free path never passes Pro to the upload flow (AI extras stay Pro)',()=>{const m=readFileSync('src/app/resume/manual/page.tsx','utf8');expect(m).toContain('isPro={access.isPro}');expect(m).not.toMatch(/ResumeUploadAndConfirm manualEntry isPro /);});
 it('requires explicit confirmation to save a parsed profile',async()=>{h.extract.mockResolvedValue('Resume with enough characters to pass the existing minimum extraction length');h.parse.mockReturnValue({profile:{...empty,name:'Verified Test'}});render(<Upload selectedFile={new File(['resume'],'resume.txt',{type:'text/plain'})} reviewOnly isPro/>);await screen.findByText('Review resume details');expect(h.save).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Confirm & save'}));await waitFor(()=>expect(h.save).toHaveBeenCalledTimes(1));expect(h.save.mock.calls[0][0].name).toBe('Verified Test');expect(h.save.mock.calls[0][0].confirmedAt).toBeTruthy();});
 it('parse failure does not present an old confirmed profile as new extracted facts',async()=>{h.profile={...empty,name:'Old profile',confirmedAt:'2026-11-24'};h.extract.mockRejectedValue(new Error('Unreadable file'));render(<Upload selectedFile={new File(['x'],'resume.txt',{type:'text/plain'})} reviewOnly isPro/>);expect(await screen.findByRole('alert')).toHaveProperty('textContent','Unreadable file');expect(screen.queryByText('Review resume details')).toBeNull();expect(h.save).not.toHaveBeenCalled();});

 it('existing confirmed users keep resume actions and native replacement upload',async()=>{h.profile={...empty,name:'Existing User',confirmedAt:'2026-11-24'};render(<ResumePage/>);expect(await screen.findByTestId('resume-card')).toBeTruthy();const input=screen.getByLabelText('Choose resume file') as HTMLInputElement;const click=vi.spyOn(input,'click');fireEvent.click(screen.getByTestId('upload-resume-button'));expect(click).toHaveBeenCalledOnce();expect(screen.queryByRole('dialog')).toBeNull();});
 it('manual Back destination is resume and save stays explicit',async()=>{render(<Manual/>);await screen.findByRole('button',{name:'Confirm & save'});expect(screen.getByRole('link',{name:'Back to resume'}).getAttribute('href')).toBe('/resume');expect(h.push).not.toHaveBeenCalled();expect(h.save).not.toHaveBeenCalled();});
 it('a different selection after a parse failure retries and confirms only its new facts',async()=>{h.extract.mockRejectedValueOnce(new Error('Unreadable file')).mockResolvedValueOnce('A second valid resume with more than forty characters for extraction');h.parse.mockReturnValue({profile:{...empty,name:'Retry User'}});const v=render(<Upload selectedFile={new File(['x'],'first.txt',{type:'text/plain'})} reviewOnly isPro/>);await screen.findByRole('alert');v.rerender(<Upload selectedFile={new File(['valid'],'second.txt',{type:'text/plain'})} reviewOnly isPro/>);expect(await screen.findByText('Review resume details')).toBeTruthy();expect(h.extract).toHaveBeenCalledTimes(2);expect(h.save).not.toHaveBeenCalled();});

 it('focuses the actual review only after parsing, once, with reduced-motion scroll',async()=>{vi.stubGlobal('matchMedia',vi.fn(()=>({matches:true})));let resolve!:(s:string)=>void;h.extract.mockReturnValue(new Promise<string>(r=>{resolve=r}));h.parse.mockReturnValue({profile:{...empty,name:'Focus Test'}});render(<Upload selectedFile={new File(['x'],'focus.txt',{type:'text/plain'})} reviewOnly isPro/>);await screen.findByRole('status');expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();resolve('A valid resume text containing more than forty characters for parsing');const heading=await screen.findByText('Review resume details');await waitFor(()=>expect(document.activeElement).toBe(heading));expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({block:'start',behavior:'auto'});const count=vi.mocked(HTMLElement.prototype.scrollIntoView).mock.calls.length;fireEvent.change(screen.getByPlaceholderText('e.g. Alex Johnson'),{target:{value:'Edited'}});expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.calls.length).toBe(count);expect(h.save).not.toHaveBeenCalled();vi.unstubAllGlobals();});

 it('shows a busy upload button and blocks a second upload while the parse runs',async()=>{
  // Owner, 15 Dec: live, a reader picked a file and the screen did not change until the review appeared - the button
  // stayed live and said "Upload resume", so nothing said a parse was running and a second upload could be fired.
  let resolve!:(s:string)=>void;
  h.extract.mockReturnValue(new Promise<string>(r=>{resolve=r;}));
  h.parse.mockReturnValue({profile:{...empty,name:'Busy Test'}});
  render(<ResumePage/>);
  await screen.findByRole('button',{name:'Upload resume'});
  fireEvent.change(screen.getByLabelText('Choose resume file'),{target:{files:[new File(['x'],'busy.txt',{type:'text/plain'})]}});
  const busy=await screen.findByRole('button',{name:'Uploading...'}) as HTMLButtonElement;
  expect(busy.disabled).toBe(true);
  expect(busy.getAttribute('aria-busy')).toBe('true');
  expect(screen.getByRole('button',{name:'Fill manually'})).toHaveProperty('disabled',true);
  resolve('A valid resume text containing more than forty characters for parsing');
  await screen.findByText('Review resume details');
 });
 it('uses the owner-final stacked left-aligned entry card',async()=>{render(<ResumePage/>);const card=await screen.findByTestId('resume-empty-state');expect(card.className).not.toContain('text-center');expect(card.querySelector('button')?.parentElement?.className).toContain('flex-col');expect(card.querySelectorAll('button')).toHaveLength(2);});

});

// Owner report, 12 Dec: the live upload came back with company and role swapped and the company truncated at the
// bracket of the date range. This renders the review screen from that same resume text, with the real parser, so the
// two positions are checked the way the user sees them.
describe('review screen shows company and role the right way round', () => {
 const LIVE_RESUME = `Aarav Mehta
aarav.mehta@example.com
Senior Backend Engineer

Summary
Backend engineer with eight years building payment and data pipelines, including ETL work.

Skills
TypeScript, Node.js, PostgreSQL, Redis, Docker, Kubernetes, AWS, GraphQL, Python, ETL

Experience
Acme Payments - Senior Backend Engineer (2021 - present)
- Led the ledger migration to PostgreSQL and cut settlement latency by 40%.

Northwind Data - Backend Engineer (2018 - 2021)
- Built the ingestion service behind the reporting product.

Education
B.Tech, Computer Science, VIT Vellore, 2014 - 2018
`;
 it('positions one and two carry the employer in Company and the title in Role', async () => {
   const real = await vi.importActual<any>('@/lib/resume/parser');
   h.extract.mockResolvedValue(LIVE_RESUME);
   h.parse.mockImplementation(real.parseResumeText);
   render(<Upload selectedFile={new File(['resume'],'resume.txt',{type:'text/plain'})} reviewOnly isPro/>);
   await screen.findByText('Review resume details');
   const companies = screen.getAllByLabelText('Company') as HTMLInputElement[];
   const roles = screen.getAllByLabelText('Role / Title') as HTMLInputElement[];
   expect(companies.map((i) => i.value)).toEqual(['Acme Payments','Northwind Data']);
   expect(roles.map((i) => i.value)).toEqual(['Senior Backend Engineer','Backend Engineer']);
   // No half a bracket anywhere.
   for (const value of [...companies.map((i) => i.value), ...roles.map((i) => i.value)]) expect(value).not.toMatch(/[([\]]/);
   // A clean line is read, not guessed, so the order is not flagged for review.
   expect(screen.queryByText(/check which is which/i)).toBeNull();
 });
 it('a guessed order says so on the card instead of looking confident', async () => {
   const real = await vi.importActual<any>('@/lib/resume/parser');
   h.extract.mockResolvedValue(`Zeta - Q4 Contract (2020 - 2021)\n- Did the work that the listing describes in detail.`);
   h.parse.mockImplementation(real.parseResumeText);
   render(<Upload selectedFile={new File(['resume'],'guess.txt',{type:'text/plain'})} reviewOnly isPro/>);
   await screen.findByText('Review resume details');
   expect(screen.getByText(/check which is which/i)).toBeTruthy();
 });
});
