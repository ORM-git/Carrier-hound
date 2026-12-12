import {it,expect,vi} from 'vitest';
// The aggregate now asks the database for grouped counts (radar_location_groups) and fills topCompanies with a bounded
// second query, so the mock has to answer both: rpc returns the fixture rows grouped the way the function groups them.
const groupsFor=(rs:any[])=>Object.values(rs.reduce((acc:any,r:any)=>{const k=[r.country_code,r.location,r.remote_scope,r.remote_eligibility].join('|');acc[k]=acc[k]||{country_code:r.country_code,location:r.location,remote_scope:r.remote_scope,remote_eligibility:r.remote_eligibility,total_count:0,verified_count:0};acc[k].total_count++;if(r.verified)acc[k].verified_count++;return acc},{}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({rpc:async(name:string)=>{if(name!=='radar_location_groups')return {data:null,error:{message:'unexpected rpc'}};return {data:groupsFor(rows),error:null}},from:(table:string)=>{let count=false;const b:any=new Proxy({},{get:(_,key)=>{
if(key==='then')return (resolve:any)=>resolve({data:count?null:rows,count:rows.length,error:null});
if(key==='maybeSingle')return async()=>({data:null,error:null});
if(key==='select')return (_:any,o:any)=>{count=!!o?.head;return b};
return ()=>b;
}});return b}})}));
const rows=[...['Bangalore','Remote worldwide'].flatMap((location,n)=>['Verified Employer',' Real Co ','',null,5].map((company,i)=>({id:`${n}-${i}`,company,location,country_code:'IN',remote_scope:n?'remote':null,remote_eligibility:n?'worldwide':null,verified:true})))];
it('actualAPI excludesmasked/blank/nonstrings fromcity+worldwide, preservingcounts',async()=>{
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://fixture.invalid');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','fixture-only');
const {GET}=await import('../route');const r=await GET(new Request('https://fixture.invalid/api/radar'));expect(r.status).toBe(200);const j=await r.json();
expect(j.cities.find((c:any)=>c.name==='Bangalore').topCompanies).toEqual(['Real Co']);
expect(j.worldwideRemote.topCompanies).toEqual(['Real Co']);expect(j.header.totalActive).toBe(10);
});
