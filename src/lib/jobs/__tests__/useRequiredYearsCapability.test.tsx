// @vitest-environment jsdom
// Superseded refresh must not authorise a commit (race regression; adapted from an independent review test).
import {renderHook,act} from '@testing-library/react';
import {it,expect,vi,afterEach,beforeEach} from 'vitest';
import {useRequiredYearsCapability, YEARS_CAPABILITY_FETCH_DEADLINE_MS} from '../useRequiredYearsCapability';
import {resetSharedJsonFetch} from '../sharedJsonFetch';
// fetchJsonShared keeps in-flight entries at module scope, so a request a test leaves hanging would otherwise be
// joined by the next test's read.
beforeEach(()=>{resetSharedJsonFetch()});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();resetSharedJsonFetch()});
// Two refreshes that overlap in time now share one request (fetchJsonShared), so the "newer" one fails at its own
// deadline rather than on a second response, and the older one's late success must still authorise nothing.
it('superseded successful refresh cannot authorize commit after newer failed refresh',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
  try{
    vi.stubEnv('NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS','true');
    const pending:((v:Response)=>void)[]=[];
    const fetchMock=vi.fn(()=>new Promise<Response>(r=>pending.push(r)));
    vi.stubGlobal('fetch',fetchMock);
    const {result,unmount}=renderHook(()=>useRequiredYearsCapability());
    await act(async()=>{pending.shift()!(new Response(JSON.stringify({requiredYearsFilter:true})));});
    expect(result.current.ready).toBe(true);
    let a!:Promise<boolean>,b!:Promise<boolean>;
    act(()=>{a=result.current.refresh();b=result.current.refresh()});
    // one request for both refreshes, not one each
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // the newer refresh fails: no answer inside the deadline
    await act(async()=>{await vi.advanceTimersByTimeAsync(YEARS_CAPABILITY_FETCH_DEADLINE_MS);});
    await expect(b).resolves.toBe(false);
    expect(result.current.ready).toBe(false);
    // the older refresh's request now answers true: it is superseded and must not authorise anything
    let authorization:boolean|undefined;
    await act(async()=>{pending.shift()!(new Response(JSON.stringify({requiredYearsFilter:true})));authorization=await a;});
    expect(authorization).toBe(false);
    expect(result.current.ready).toBe(false);
    unmount();
  }finally{vi.useRealTimers();}
});
it('leaves no pending timers after a fast success, a rejection, a superseded check or unmount', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    vi.stubEnv('NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS', 'true');
    let body: unknown = { requiredYearsFilter: true };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
    const { result, unmount } = renderHook(() => useRequiredYearsCapability());
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(result.current.ready).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    body = { requiredYearsFilter: false };
    await act(async () => { await result.current.refresh(); });
    expect(result.current.ready).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('boom'); }));
    await act(async () => { await result.current.refresh(); });
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
