// @vitest-environment jsdom
import React from 'react';
import {render,screen,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const h=vi.hoisted(()=>({extract:vi.fn(),parse:vi.fn(),save:vi.fn()}));
vi.mock('next/navigation',()=>{const router={push:vi.fn(),replace:vi.fn()};return {useRouter:()=>router};});
vi.mock('next/link',()=>({default:({href,children,prefetch:_prefetch,...p}:any)=><a href={href} {...p}>{children}</a>}));
vi.mock('@/lib/ai/groq',()=>({getGroqApiKey:()=>null,extractResumeFactsWithGroq:vi.fn()}));
vi.mock('@/lib/resume/parser',async()=>({...await vi.importActual<any>('@/lib/resume/parser'),extractTextFromFile:h.extract,parseResumeText:h.parse}));
vi.mock('@/lib/resume/storage',()=>({getCandidateProfile:async()=>null,deleteCandidateProfile:vi.fn(),saveCandidateProfileLocally:vi.fn(),saveCandidateProfileToSupabase:h.save}));
import Upload from '../ResumeUploadAndConfirm';

const empty={name:'',email:'',phone:'',headline:'',skills:[],experience:[],education:[],certifications:[],updatedAt:'2026-11-25'};
const position=(needsReview:boolean)=>({id:'exp-1',company:'Acme Corp',role:'MSc Physics Faculty',startDate:'2021',endDate:'Present',bullets:[],needsReview});
const education=(needsReview:boolean)=>({id:'edu-1',degree:'MSc Physics',institution:'Delhi University',year:'2021',needsReview});

/** Owner 9 Dec: the banner tells the user why a row they can see is flagged. Text they read is not
 *  verified by a typecheck, so each state is rendered and the sentence is asserted as it appears. */
function banner(): HTMLElement {
  const strong = screen.getByText((_, el) => Boolean(el && el.tagName === 'STRONG' && /review:/.test(el.textContent || '')));
  return strong.parentElement as HTMLElement;
}

async function renderWith(profile:any){
  h.extract.mockResolvedValue('A resume with more than forty characters so extraction proceeds');
  h.parse.mockReturnValue({profile:{...empty,...profile}});
  render(<Upload selectedFile={new File(['x'],'r.txt',{type:'text/plain'})} reviewOnly isPro />);
  await screen.findByText('Review resume details');
}

beforeEach(()=>{h.extract.mockReset();h.parse.mockReset();h.save.mockReset();HTMLElement.prototype.scrollIntoView=vi.fn();});
afterEach(cleanup);

describe('review banner copy',()=>{
  it('position only: says what to check on a position and why a degree line is kept',async()=>{
    await renderWith({experience:[position(true)],education:[education(false)]});
    const b=banner();
    expect(b.textContent).toContain('Check the job title, dates and company name on the flagged position.');
    expect(b.textContent).toContain('If this is actually a degree, delete it.');
    expect(b.textContent).not.toContain('parser');
    expect(b.textContent).not.toContain('flagged education entry');
  });

  it('education only: says to check dates and institution, and nothing about positions',async()=>{
    await renderWith({experience:[position(false)],education:[education(true)]});
    const b=banner();
    expect(b.textContent).toContain('Check the dates and institution on the flagged education entry.');
    expect(b.textContent).not.toContain('Check the job title');
  });

  it('both: carries both sentences, each about its own row',async()=>{
    await renderWith({experience:[position(true)],education:[education(true)]});
    const b=banner();
    expect(b.textContent).toContain('Check the job title, dates and company name on the flagged position.');
    expect(b.textContent).toContain('Check the dates and institution on the flagged education entry.');
  });

  it('says "1 item needs review" for one flagged row',async()=>{
    await renderWith({experience:[position(true)],education:[education(false)]});
    expect(screen.getByText('1 item needs review:')).toBeTruthy();
  });

  it('says "4 items need review" for four flagged rows',async()=>{
    await renderWith({
      experience:[position(true),{...position(true),id:'exp-2'},{...position(true),id:'exp-3'}],
      education:[education(true)],
    });
    expect(screen.getByText('4 items need review:')).toBeTruthy();
  });

  it('nothing flagged: no banner at all',async()=>{
    await renderWith({experience:[position(false)],education:[education(false)]});
    expect(screen.queryByText(/need review:/)).toBeNull();
  });
});
