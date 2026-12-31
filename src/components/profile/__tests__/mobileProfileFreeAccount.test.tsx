// @vitest-environment jsdom
import {createElement} from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import MobileProfileSources from '../MobileProfileSources';
const auth=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase/client',()=>({createClient:()=>({auth:{getSession:auth}})}));
const push=vi.hoisted(()=>vi.fn());
const router=vi.hoisted(()=>({push,replace:vi.fn()}));
vi.mock('next/navigation',()=>({useRouter:()=>router}));
vi.mock('@/components/resume/ResumeUploadAndConfirm',()=>({default:()=>createElement('div',{'data-testid':'review-file'})}));
afterEach(()=>{cleanup();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks()});
const card=(isPro:boolean|undefined)=>createElement(MobileProfileSources,{candidate:null,isPro,onProfileConfirmed:vi.fn()});

// Owner, 31 Dec 2026: "when they gonna click upload resume just redirect to them to the pricing page". The controls keep
// their place and their look; for a Free account only the press changes.
describe('a Free account goes to the plans from both saves on /profile',()=>{
 const PRICING='/pricing?next=%2Fprofile';
 const pdf=()=>new File(['abc'],'resume.pdf',{type:'application/pdf'});
 const mount=(isPro:boolean|undefined)=>{
   vi.stubEnv('NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED','true');
   auth.mockResolvedValue({data:{session:{access_token:'fixture-token'}}});
   return render(card(isPro));
 };
 const posts=(f:any)=>f.mock.calls.filter((c:any)=>c[1]?.method==='POST');
 it('Upload Your Resume goes to the plans with /profile as the way back, and no file picker opens',()=>{
   vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:200})));
   mount(false);
   const picker=vi.spyOn(screen.getByLabelText('Upload profile resume') as HTMLInputElement,'click');
   fireEvent.click(screen.getByRole('button',{name:'Upload Your Resume'}));
   expect(push.mock.calls).toEqual([[PRICING]]);
   expect(picker).not.toHaveBeenCalled();
 });
 it('the LinkedIn save goes to the plans and sends nothing',async()=>{
   const fetcher=vi.fn(async(..._a:any[])=>new Response('{}',{status:200}));vi.stubGlobal('fetch',fetcher);
   mount(false);
   fireEvent.click(screen.getByText('Save Your LinkedIn URL'));
   await waitFor(()=>expect(push.mock.calls).toEqual([[PRICING]]));
   expect(posts(fetcher)).toHaveLength(0);
   expect(screen.queryByRole('alert')).toBeNull();
 });
 it('a file picked before the plan answered cannot be saved when the answer is Free',()=>{
   vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:200})));
   const view=mount(undefined);
   fireEvent.change(screen.getByLabelText('Upload profile resume'),{target:{files:[pdf()]}});
   expect(push).not.toHaveBeenCalled();
   view.rerender(card(false));
   expect(push.mock.calls).toEqual([[PRICING]]);
   expect(screen.queryByTestId('review-file')).toBeNull();
 });
 it("the server's Free answer is the same trip, not an error under the button",async()=>{
   vi.stubGlobal('fetch',vi.fn(async(_u:string,init?:any)=>init?.method==='POST'
     ? new Response(JSON.stringify({error:'Pro plan required',code:'PRO_REQUIRED'}),{status:403})
     : new Response('{}',{status:200})));
   mount(undefined);
   fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://linkedin.com/in/fixture-user'}});
   fireEvent.click(screen.getByText('Save Your LinkedIn URL'));
   await waitFor(()=>expect(push.mock.calls).toEqual([[PRICING]]));
   expect(screen.queryByRole('alert')).toBeNull();
 });
 it.each([[true],[undefined]])('a plan of %s opens the file picker as before',(plan)=>{
   vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:200})));
   mount(plan);
   const picker=vi.spyOn(screen.getByLabelText('Upload profile resume') as HTMLInputElement,'click');
   fireEvent.click(screen.getByRole('button',{name:'Upload Your Resume'}));
   expect(picker).toHaveBeenCalledTimes(1);
   expect(push).not.toHaveBeenCalled();
 });
});
