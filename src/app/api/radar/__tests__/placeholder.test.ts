import {it,expect} from 'vitest';
import {buildRadarPayload} from '@/lib/jobs/radarAggregate';
import { MASKED_COMPANY_PLACEHOLDER } from '@/lib/jobs/radarCompanies';
// Company names exist only on the paged read: the grouped read carries none. Since row 424 only the scheduled refresh
// pages, so this calls the builder the way that job does rather than through the route.
const client:any={rpc:async()=>({data:null,error:{message:'not deployed'}}),from:(table:string)=>{let count=false;const b:any=new Proxy({},{get:(_,key)=>{
if(key==='then')return (resolve:any)=>resolve({data:count?null:rows,count:rows.length,error:null});
if(key==='maybeSingle')return async()=>({data:null,error:null});
if(key==='select')return (_:any,o:any)=>{count=!!o?.head;return b};
return ()=>b;
}});return b}};
const rows=[...['Bangalore','Remote worldwide'].flatMap((location,n)=>[MASKED_COMPANY_PLACEHOLDER,' Real Co ','',null,5].map((company,i)=>({id:`${n}-${i}`,company,location,country_code:'IN',remote_scope:n?'remote':null,remote_eligibility:n?'worldwide':null,verified:true})))];
it('the paged aggregate excludesmasked/blank/nonstrings fromcity+worldwide, preservingcounts',async()=>{
const j=await buildRadarPayload(client,{allowPagedRead:true});
// The row's location is the source's spelling ('Bangalore'); the bucket is named by the registry,
// which is 'Bengaluru' since the owner set the canonical spelling on 20 Dec 2026.
expect(j.cities.find((c:any)=>c.name==='Bengaluru').topCompanies).toEqual(['Real Co']);
expect(j.worldwideRemote.topCompanies).toEqual(['Real Co']);expect(j.header.totalActive).toBe(10);
});
