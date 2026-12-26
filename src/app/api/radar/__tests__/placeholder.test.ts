import {it,expect,vi} from 'vitest';
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({from:(table:string)=>{let count=false;const b:any=new Proxy({},{get:(_,key)=>{
if(key==='then')return (resolve:any)=>resolve({data:count?null:rows,count:rows.length,error:null});
if(key==='maybeSingle')return async()=>({data:null,error:null});
if(key==='select')return (_:any,o:any)=>{count=!!o?.head;return b};
return ()=>b;
}});return b}})}));
const rows=[...['Bangalore','Remote worldwide'].flatMap((location,n)=>['Verified Employer',' Real Co ','',null,5].map((company,i)=>({id:`${n}-${i}`,company,location,country_code:'IN',remote_scope:n?'remote':null,remote_eligibility:n?'worldwide':null,verified:true})))];
// Re-pointed 26 Dec 2026: the reader route no longer builds the aggregate (owner: the reader path stops building and
// the ingest run writes the row), so this cell now drives the builder directly. The claim is unchanged - the payload
// excludes masked, blank and non-string employers from both the city and the worldwide buckets - and it is kept here
// rather than deleted because it is the only cell that holds the masking.
it('the aggregate excludesmasked/blank/nonstrings fromcity+worldwide, preservingcounts',async()=>{
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://fixture.invalid');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture-only');
const {buildRadarPayload}=await import('@/lib/jobs/radarAggregate');
const {createClient}=await import('@supabase/supabase-js');
const j=await buildRadarPayload((createClient as any)({auth:{persistSession:false}}));
// The row's location is the source's spelling ('Bangalore'); the bucket is named by the registry,
// which is 'Bengaluru' since the owner set the canonical spelling on 20 Dec 2026.
expect(j.cities.find((c:any)=>c.name==='Bengaluru').topCompanies).toEqual(['Real Co']);
expect(j.worldwideRemote.topCompanies).toEqual(['Real Co']);expect(j.header.totalActive).toBe(10);
});
