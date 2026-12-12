import { describe,it,expect,vi } from 'vitest';
vi.mock('@/lib/onboarding/resumeParse',()=>({loadResumeProfileForRanking:vi.fn(async()=>null)}));
vi.mock('@/config/onboarding',()=>({isOnboardingStep2EnabledServer:()=>false}));
import {loadDisplayScoreAnswers,sharedDisplayBreakdown,sharedDisplayScore} from '../displayScore';
import {scoreJobRecommendation} from '../recommendations';
import {clampMatchScore,remapMatchScore} from '@/lib/matcher/scoring';
const row={id:'51dbea38-a70d-4de8-a940-f18f0eca6ed7',title:'Frontend Engineer',remote:true,remote_scope:'worldwide',job_type:'full-time',country_code:'US',location:'Remote',category:'engineering',description:'React TypeScript applications',skills:['React','TypeScript'],posted_at:'2026-11-01'};
const prefs={roles:['Frontend Engineer'],experience_level:'mid',remote_preference:'remote',locations:['United States'],employment_types:['full-time']};
function db(data:any,error:any=null){const eq=vi.fn(()=>({maybeSingle:async()=>({data,error})}));return {from:vi.fn(()=>({select:()=>({eq})})),eq};}
describe('one display score across feed/detail/reload',()=>{
 it('loads only the authenticated user saved profile and computes the identical server score on all routes',async()=>{const store=db(prefs);const answers=await loadDisplayScoreAnswers(store,'user-a');expect(store.eq).toHaveBeenCalledWith('user_id','user-a');const feed=sharedDisplayScore(row,answers);const detail=sharedDisplayScore({...row},await loadDisplayScoreAnswers(store,'user-a'));const reload=sharedDisplayScore(JSON.parse(JSON.stringify(row)),await loadDisplayScoreAnswers(store,'user-a'));expect(feed).toBe(clampMatchScore(scoreJobRecommendation(row,answers!).score));expect([feed,detail,reload]).toEqual([feed,feed,feed]);});
 it('does not invent a guest score or use a failed/empty preferences read',async()=>{const store=db(null);expect(await loadDisplayScoreAnswers(store,null)).toBeNull();expect(store.from).not.toHaveBeenCalled();expect(await loadDisplayScoreAnswers(store,'user')).toBeNull();expect(await loadDisplayScoreAnswers(db(prefs,{message:'offline'}),'user')).toBeNull();expect(sharedDisplayScore(row,null)).toBeNull();});
 it('changes all surfaces together after a profile update, without localStorage',async()=>{const a=await loadDisplayScoreAnswers(db(prefs),'user');const b=await loadDisplayScoreAnswers(db({...prefs,roles:['Finance Manager'],remote_preference:'onsite'}),'user');expect(sharedDisplayScore(row,a)).not.toBe(sharedDisplayScore(row,b));});
});

describe('sharedDisplayBreakdown (resume-less preference parts, owner 9 Dec)',()=>{
 it('returns each preference part as a whole % of its own maximum, in the same display mode as the score',()=>{const a=prefs as any;const now=Date.now();const b=scoreJobRecommendation(row as any,a,now,'display').breakdown;const pct=(p:number|undefined,m:number)=>Math.max(0,Math.min(100,Math.round(((p??0)/m)*100)));expect(sharedDisplayBreakdown(row as any,a,true,now)).toEqual({role:pct(b.roleScore,40),location:pct(b.locationScore,30),level:pct(b.experienceScore,20),jobType:pct(b.jobTypeScore,10),recency:pct(b.recencyScore,5),reasons:scoreJobRecommendation(row as any,a,now,'display').reasons});});
 it('explains a gated row: the parts are the ones the printed score used, and the gate is named',()=>{const a={roles:['Frontend Engineer'],experience_level:'mid',locations:['India'],country:'India',countryCode:'IN'} as any;const abroad={...row,remote:false,remote_scope:null,country_code:'DE',country:'Germany',location:'Berlin, DE'};const b=sharedDisplayBreakdown(abroad as any,a,true,Date.now())!;expect(sharedDisplayScore(abroad as any,a)!).toBeGreaterThan(0);expect(b.location).toBe(0);expect(b.reasons.some(r=>r.startsWith('Location mismatch'))).toBe(true);const home={...row,country_code:'IN',country:'India',location:'Pune, IN'} as any;const h=sharedDisplayBreakdown(home,a,true,Date.now())!;expect(h.location).toBeGreaterThan(0);expect(h.reasons.some(r=>r.startsWith('Location mismatch'))).toBe(false);});
 it('a two-letter country code never matches inside another place name',()=>{const a={roles:['Frontend Engineer'],experience_level:'mid',locations:['in'],country:'India',countryCode:'IN'} as any;const berlin={...row,country_code:'DE',country:'Germany',location:'Berlin, DE'};expect(sharedDisplayBreakdown(berlin as any,a,true,Date.now())!.reasons.some(r=>r.startsWith('Location match'))).toBe(false);const blr={...row,country_code:'IN',country:'India',location:'Bengaluru, IN'};expect(sharedDisplayBreakdown(blr as any,a,true,Date.now())!.reasons.some(r=>r.startsWith('Location match'))).toBe(true);});
 it('returns null without saved answers',()=>{expect(sharedDisplayBreakdown(row as any,null)).toBeNull();});
 it('strips description, skills and salary for non-paid viewers (same parts as if those fields were absent)',()=>{const a=prefs as any;const now=Date.now();const rich={...row,description:'senior graphql kubernetes dashboards',skills:['GraphQL','Kubernetes'],salary_min:100000,salary_max:200000,salary_text:'$100k - $200k',currency:'USD'};const stripped={...rich,description:undefined,skills:undefined,salary_text:undefined,salary_min:undefined,salary_max:undefined,currency:undefined};expect(sharedDisplayBreakdown(rich as any,a,false,now)).toEqual(sharedDisplayBreakdown(stripped as any,a,true,now));});
});

describe('the tiles and the ring are the same number (owner, 12 Dec: two places computing one number differently)',()=>{
 const MAXES={role:40,location:30,level:20,jobType:10,recency:5} as const;
 // A row set that includes the cases the old code got wrong: a gated row, a worldwide-remote row, a stale row,
 // a title far above the reader's level, and a plain good match.
 const rows=[
  {...row},
  {...row,remote:false,remote_scope:null,country_code:'DE',country:'Germany',location:'Berlin, DE'},
  {...row,country_code:'IN',country:'India',location:'Pune, IN',posted_at:'2025-01-04'},
  {...row,title:'Director of Engineering',posted_at:new Date(Date.now()-864e5).toISOString()},
  {...row,title:'Barista',category:'hospitality',location:'Lisbon, PT',country:'Portugal',country_code:'PT',remote:false,remote_scope:null},
 ];
 const profiles=[
  {roles:['Frontend Engineer'],experience_level:'mid',locations:['India'],country:'India',countryCode:'IN'},
  {roles:['Frontend Engineer'],experience_level:'mid',remote_preference:'remote',locations:['United States'],country:'United States',countryCode:'US'},
 ];
 it('recombining the parts reproduces the printed score for every row, gated or not',()=>{
  for(const p of profiles) for(const r of rows){
   const a=p as any;const b=sharedDisplayBreakdown(r as any,a,true)!;const printed=sharedDisplayScore(r as any,a)!;
   const fromTiles=Object.entries(MAXES).reduce((sum,[k,max])=>sum+((b as any)[k]*max)/100,0);
   // Each tile is a rounded whole %, so allow the rounding (5 tiles x 0.5% of their own max).
   expect(Math.abs(remapMatchScore(fromTiles)-printed)).toBeLessThanOrEqual(5);
   // And the old failure mode: a ring with something in it while every tile reads 0.
   if(printed>5) expect(b.role+b.location+b.level+b.jobType+b.recency).toBeGreaterThan(0);
  }
 });
 it('a gated row still explains itself: the gate is named and its own tile is zero',()=>{
  const a=profiles[0] as any;const abroad=rows[1] as any;const b=sharedDisplayBreakdown(abroad,a,true)!;
  expect(b.location).toBe(0);expect(b.reasons.some(r=>r.startsWith('Location mismatch'))).toBe(true);
 });
});
