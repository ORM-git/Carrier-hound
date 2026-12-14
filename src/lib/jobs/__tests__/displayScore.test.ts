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
 it('loads only the authenticated user saved profile and computes the identical server score on all routes',async()=>{const store=db(prefs);const answers=await loadDisplayScoreAnswers(store,'user-a');expect(store.eq).toHaveBeenCalledWith('user_id','user-a');const feed=sharedDisplayScore(row,answers);const detail=sharedDisplayScore({...row},await loadDisplayScoreAnswers(store,'user-a'));const reload=sharedDisplayScore(JSON.parse(JSON.stringify(row)),await loadDisplayScoreAnswers(store,'user-a'));expect(feed).toBe(clampMatchScore(remapMatchScore(scoreJobRecommendation(row,answers!).score)));expect([feed,detail,reload]).toEqual([feed,feed,feed]);});
 it('does not invent a guest score or use a failed/empty preferences read',async()=>{const store=db(null);expect(await loadDisplayScoreAnswers(store,null)).toBeNull();expect(store.from).not.toHaveBeenCalled();expect(await loadDisplayScoreAnswers(store,'user')).toBeNull();expect(await loadDisplayScoreAnswers(db(prefs,{message:'offline'}),'user')).toBeNull();expect(sharedDisplayScore(row,null)).toBeNull();});
 it('changes all surfaces together after a profile update, without localStorage',async()=>{const a=await loadDisplayScoreAnswers(db(prefs),'user');const b=await loadDisplayScoreAnswers(db({...prefs,roles:['Finance Manager'],remote_preference:'onsite'}),'user');expect(sharedDisplayScore(row,a)).not.toBe(sharedDisplayScore(row,b));});
});

describe('sharedDisplayBreakdown (resume-less preference parts, owner 9 Dec)',()=>{
 it('returns each preference part as a whole % of its own maximum',()=>{const a=prefs as any;const now=Date.now();const b=scoreJobRecommendation(row as any,a,now).breakdown;const pct=(p:number|undefined,m:number)=>Math.max(0,Math.min(100,Math.round(((p??0)/m)*100)));// `a` is a raw preferences row, so it carries experience_level rather than the answers' experienceLevel: the level
 // part is unset here and reports null, never a 0% tile.
 // The two non-preference parts are part of the same total: null here because this reader has no parsed resume and no
 // saved preferred skills, so neither was measured. The five preference parts are unchanged.
 expect(sharedDisplayBreakdown(row as any,a,true,now)).toEqual({role:pct(b.roleScore,40),location:pct(b.locationScore,30),level:null,jobType:pct(b.jobTypeScore,10),recency:pct(b.recencyScore,5),resume:null,preferredSkills:null});});
 it('returns null without saved answers',()=>{expect(sharedDisplayBreakdown(row as any,null)).toBeNull();});
 it('strips description, skills and salary for non-paid viewers (same parts as if those fields were absent)',()=>{const a=prefs as any;const now=Date.now();const rich={...row,description:'senior graphql kubernetes dashboards',skills:['GraphQL','Kubernetes'],salary_min:100000,salary_max:200000,salary_text:'$100k - $200k',currency:'USD'};const stripped={...rich,description:undefined,skills:undefined,salary_text:undefined,salary_min:undefined,salary_max:undefined,currency:undefined};expect(sharedDisplayBreakdown(rich as any,a,false,now)).toEqual(sharedDisplayBreakdown(stripped as any,a,true,now));});
});
