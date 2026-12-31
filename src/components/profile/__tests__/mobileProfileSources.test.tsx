// @vitest-environment jsdom
import React from 'react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import MobileProfileSources from '../MobileProfileSources';
// These cells save, so the account is Pro: a Free one goes to the plans (mobileProfileFreeAccount.test.tsx).
const Sources=(props:any)=>React.createElement(MobileProfileSources,{...props,isPro:true});
const auth=vi.hoisted(()=>vi.fn());
const refresh=vi.hoisted(()=>vi.fn(async()=>({data:{session:null},error:null})));
vi.mock('@/lib/supabase/client',()=>({createClient:()=>({auth:{getSession:auth,refreshSession:refresh}})}));
const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('@/components/resume/ResumeUploadAndConfirm',()=>({default:({selectedFile}:any)=><div data-testid="review-file">{selectedFile.name}</div>}));
afterEach(()=>{cleanup();vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks()});
function setup(initialLinkedinUrl=''){vi.stubEnv('NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED','true');auth.mockResolvedValue({data:{session:{access_token:'fixture-token'}}});return render(<Sources email="fixture@example.test" initialLinkedinUrl={initialLinkedinUrl} candidate={null} isPro={false} onProfileConfirmed={vi.fn()}/>)}
describe('phone Profile reference cards preserve real contracts',()=>{
 it('keeps the original large icons within compact cards and accessible actions',()=>{
   setup();
   const source=screen.getByTestId('mobile-profile-sources');
   expect(source.classList.contains('space-y-2')).toBe(true);
   for(const label of ['LinkedIn profile','Resume source']){
     const card=screen.getByRole('region',{name:label});
     expect(card.classList.contains('py-2')).toBe(true);
     const icon=card.querySelector(':scope > div');
     expect(icon).not.toBeNull();
     expect(icon!.classList.contains('h-[100px]')).toBe(true);
     expect(icon!.classList.contains('w-[100px]')).toBe(true);
     expect(icon!.classList.contains('mb-1')).toBe(true);
     const glyph=icon!.querySelector('svg');
     expect(glyph?.classList.contains('h-12')).toBe(true);
     expect(glyph?.classList.contains('w-12')).toBe(true);
   }
   for(const label of ['Save Your LinkedIn URL','Upload Your Resume']){
     const button=screen.getByRole('button',{name:label});
     expect(button.classList.contains('min-h-[44px]')).toBe(true);
   }
 });
 it('labels the PC-only resume destination without promising mobile tools',()=>{setup();expect(screen.getByRole('link',{name:'Resume tools on computer'}).getAttribute('href')).toBe('/resume');expect(screen.queryByRole('link',{name:'View and manage your resume'})).toBeNull();});
 it('normalizes and saves through existing authenticated API, then shows acknowledged state',async()=>{const fetcher=vi.fn(async()=>new Response(JSON.stringify({linkedinUrl:'https://www.linkedin.com/in/fixture-user'}),{status:200}));vi.stubGlobal('fetch',fetcher);setup();fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'linkedin.com/in/fixture-user?x=1'}});fireEvent.click(screen.getByText('Save Your LinkedIn URL'));await waitFor(()=>expect(screen.getByRole('status').textContent).toBe('LinkedIn URL saved'));expect(fetcher).toHaveBeenCalledWith('/api/onboarding/linkedin',expect.objectContaining({headers:expect.objectContaining({Authorization:'Bearer fixture-token'}),body:JSON.stringify({linkedinUrl:'https://www.linkedin.com/in/fixture-user',surface:'profile'})}));});
 it('invalid URL does not send, failed update keeps draft but never reports saved',async()=>{const fetcher=vi.fn(async()=>new Response(JSON.stringify({error:'Fixture unavailable'}),{status:500}));vi.stubGlobal('fetch',fetcher);setup('https://www.linkedin.com/in/old-user');const posts=()=>fetcher.mock.calls.filter(c=>String((c as any)[1]?.method||'GET')==='POST');fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://evil.test/in/no'}});fireEvent.click(screen.getByText('Update Your LinkedIn URL'));expect(posts()).toHaveLength(0);fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://linkedin.com/in/new-user'}});fireEvent.click(screen.getByText('Update Your LinkedIn URL'));await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('Fixture unavailable'));expect(screen.queryByRole('status')).toBeNull();});
 it('honors disabled server-feature surface without fetching',()=>{vi.stubEnv('NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED','false');const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);render(<Sources candidate={null} isPro={false} onProfileConfirmed={vi.fn()}/>);expect((screen.getByText('Save Your LinkedIn URL') as HTMLButtonElement).disabled).toBe(true);expect(fetcher).not.toHaveBeenCalled();});
 // Owner report 13 Dec: four presses and no save, because the only signal was a 12px red line under the button.
 // A session that is gone now gets the treatment every other page gives it - a trip to /login - rather than a message.
 it('expired session sends the reader to /login with returnTo instead of a line under the button',async()=>{setup();auth.mockResolvedValue({data:{session:null}});const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://linkedin.com/in/fixture-user'}});fireEvent.click(screen.getByText('Save Your LinkedIn URL'));await waitFor(()=>expect(replace).toHaveBeenCalledWith('/login?returnTo=/profile'));expect(fetcher.mock.calls.filter(c=>String((c as any)[1]?.method||'GET')==='POST')).toHaveLength(0);});
 it('a 401 from the save sends the reader to /login too, because the browser can hold a dead token',async()=>{const fetcher=vi.fn(async()=>new Response(JSON.stringify({error:'Unauthorized'}),{status:401}));vi.stubGlobal('fetch',fetcher);setup();fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://linkedin.com/in/fixture-user'}});fireEvent.click(screen.getByText('Save Your LinkedIn URL'));await waitFor(()=>expect(replace).toHaveBeenCalledWith('/login?returnTo=/profile'));});
 it('valid file enters existing review flow; oversized file is rejected and no fake filename shown',()=>{setup();expect(screen.queryByText(/resume.pdf/)).toBeNull();const input=screen.getByLabelText('Upload profile resume');const bad=new File(['pdf'],'big.pdf',{type:'application/pdf'});Object.defineProperty(bad,'size',{value:11*1024*1024});fireEvent.change(input,{target:{files:[bad]}});expect(screen.getByRole('alert').textContent).toContain('10MB');expect(screen.queryByTestId('review-file')).toBeNull();fireEvent.change(input,{target:{files:[new File(['abc'],'resume.pdf',{type:'application/pdf'})]}});expect(screen.getByTestId('review-file').textContent).toBe('resume.pdf');});
});

// Owner report, 12 Dec: the URL saved and then disappeared on reload, because the write went to the auth record while
// the page read the copy of user_metadata the browser had cached at sign-in. The card now asks the server on mount.
describe('the saved LinkedIn URL survives a reload',()=>{
 it('fills the field from the server read when the cached session has no value',async()=>{
   vi.stubEnv('NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED','true');
   auth.mockResolvedValue({data:{session:{access_token:'fixture-token'}}});
   const fetcher=vi.fn(async(_url:string,init?:any)=>init?.method==='GET'
     ? new Response(JSON.stringify({ok:true,linkedinUrl:'https://www.linkedin.com/in/saved-earlier'}),{status:200})
     : new Response(JSON.stringify({error:'unexpected'}),{status:500}));
   vi.stubGlobal('fetch',fetcher);
   render(<Sources email="fixture@example.test" initialLinkedinUrl="" candidate={null} isPro={false} onProfileConfirmed={vi.fn()}/>);
   const input=screen.getByLabelText('LinkedIn profile URL') as HTMLInputElement;
   await waitFor(()=>expect(input.value).toBe('https://www.linkedin.com/in/saved-earlier'));
   // A read, never a write: nothing was saved on mount.
   expect(fetcher.mock.calls.filter(c=>String((c as any)[1]?.method||'GET')==='POST')).toHaveLength(0);
   // And the button reads as an update, since the value is known.
   expect(screen.getByText('Update Your LinkedIn URL')).toBeTruthy();
 });
 it('does not overwrite what the user is typing with the stored value',async()=>{
   vi.stubEnv('NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED','true');
   auth.mockResolvedValue({data:{session:{access_token:'fixture-token'}}});
   // Held in an object rather than a `let` so the type stays callable: TS narrows a `let` assigned null in the
   // enclosing scope to `null` at the call site, which is what the type check flagged here.
   const deferred:{release?:((r:Response)=>void)}={};
   const fetcher=vi.fn((_url:string,init?:any)=>init?.method==='GET'
     ? new Promise<Response>(r=>{deferred.release=r;})
     : Promise.resolve(new Response(JSON.stringify({ok:true}),{status:200})));
   vi.stubGlobal('fetch',fetcher);
   render(<Sources email="fixture@example.test" initialLinkedinUrl="" candidate={null} isPro={false} onProfileConfirmed={vi.fn()}/>);
   fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://www.linkedin.com/in/typed-now'}});
   deferred.release?.(new Response(JSON.stringify({ok:true,linkedinUrl:'https://www.linkedin.com/in/saved-earlier'}),{status:200}));
   await waitFor(()=>expect(screen.getByLabelText('LinkedIn profile URL')).toHaveProperty('value','https://www.linkedin.com/in/typed-now'));
 });
 it('refreshes the cached session after a save so the next read sees the value',async()=>{
   vi.stubEnv('NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED','true');
   auth.mockResolvedValue({data:{session:{access_token:'fixture-token'}}});
   const fetcher=vi.fn(async(_url:string,init?:any)=>init?.method==='GET'
     ? new Response(JSON.stringify({ok:true,linkedinUrl:null}),{status:200})
     : new Response(JSON.stringify({ok:true,linkedinUrl:'https://www.linkedin.com/in/fixture-user'}),{status:200}));
   vi.stubGlobal('fetch',fetcher);
   render(<Sources email="fixture@example.test" initialLinkedinUrl="" candidate={null} isPro={false} onProfileConfirmed={vi.fn()}/>);
   fireEvent.change(screen.getByLabelText('LinkedIn profile URL'),{target:{value:'https://linkedin.com/in/fixture-user'}});
   fireEvent.click(screen.getByText('Save Your LinkedIn URL'));
   await waitFor(()=>expect(screen.getByRole('status').textContent).toBe('LinkedIn URL saved'));
   expect(refresh).toHaveBeenCalled();
 });
});
