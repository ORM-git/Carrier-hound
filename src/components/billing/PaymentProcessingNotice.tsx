'use client';
import React, {useEffect, useRef, useState} from 'react';

export interface PendingPayment { orderId: string; paymentId: string; retry: () => Promise<void> }

/**
 * The panel a buyer sees while a payment is unconfirmed.
 *
 * Leaving this panel used to depend on verify alone, while the webhook is what actually grants the plan, so a
 * captured payment could sit here forever. It now also checks the ORDER status itself: every 3 seconds, for 60
 * seconds of a tab the buyer can actually see, and it stops for good on unmount, on confirmation, or at the end
 * of the budget. Time spent hidden is paused rather than spent, so backgrounding the tab cannot burn the budget
 * on checks that never ran. It never charges, never creates an order, and never turns a failed verify into a
 * success - it only adds information, and verify stays the fast path.
 */
const POLL_INTERVAL_MS = 3000;
const POLL_BUDGET_MS = 60000;

interface ConfirmedPayment { planName?: string | null; periodEnd?: string | null }

export default function PaymentProcessingNotice({payment}: {payment: PendingPayment}) {
  const [checking,setChecking]=useState(false);
  const [confirmed,setConfirmed]=useState<ConfirmedPayment|null>(null);
  const [exhausted,setExhausted]=useState(false);
  const alive=useRef(true);

  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);

  useEffect(()=>{
    if(confirmed)return;
    let timer: ReturnType<typeof setTimeout>|null=null;
    let stopped=false;
    // The budget is 60 seconds of VISIBLE time. Hidden time is paused, not spent: a buyer who backgrounds the
    // tab and comes back must still get the checks they were promised, instead of a panel that says we never
    // received confirmation after polling nothing.
    let budgetLeft=POLL_BUDGET_MS;
    let runningSince: number|null=Date.now();
    let finished=false;
    const isHidden=()=>typeof document!=="undefined"&&document.visibilityState==="hidden";
    const pause=()=>{if(runningSince!==null){budgetLeft-=Date.now()-runningSince;runningSince=null;}};
    const resume=()=>{if(runningSince===null)runningSince=Date.now();};
    const left=()=>budgetLeft-(runningSince===null?0:Date.now()-runningSince);
    const stopExhausted=()=>{finished=true;setExhausted(true);};

    const poll=async()=>{
      if(stopped||!alive.current||finished)return;
      if(isHidden()){pause();timer=setTimeout(poll,POLL_INTERVAL_MS);return;}
      resume();
      if(left()<=0){stopExhausted();return;}
      try{
        const {createClient}=await import("@/lib/supabase/client");
        const {data:{session}}=await createClient().auth.getSession();
        const res=await fetch(`/api/billing/razorpay/order-status?id=${encodeURIComponent(payment.orderId)}`,{
          headers:session?.access_token?{Authorization:`Bearer ${session.access_token}`}:{},
        });
        const data=await res.json().catch(()=>({}));
        if(!alive.current||stopped)return;
        if(res.ok&&data?.paid===true){finished=true;setConfirmed({planName:data.planName,periodEnd:data.periodEnd});return;}
      }catch{
        // A failed check adds nothing and hides nothing: the manual button and verify are still there.
      }
      if(!alive.current||stopped)return;
      if(isHidden())pause();
      if(left()<=0){stopExhausted();return;}
      timer=setTimeout(poll,POLL_INTERVAL_MS);
    };

    // Coming back into view spends no budget on the interval it was hidden for: check straight away.
    const onVisibilityChange=()=>{
      if(stopped||finished)return;
      if(isHidden()){pause();return;}
      resume();
      if(timer)clearTimeout(timer);
      timer=setTimeout(poll,0);
    };
    if(typeof document!=="undefined"&&document.addEventListener)document.addEventListener("visibilitychange",onVisibilityChange);

    timer=setTimeout(poll,POLL_INTERVAL_MS);
    return ()=>{
      stopped=true;
      if(timer)clearTimeout(timer);
      if(typeof document!=="undefined"&&document.removeEventListener)document.removeEventListener("visibilitychange",onVisibilityChange);
    };
  },[payment.orderId,confirmed]);

  const check=async()=>{if(checking)return;setChecking(true);try{await payment.retry()}catch{/* Keep unresolved status, never initiate another charge. */}finally{setChecking(false)}};

  if(confirmed){
    const endDate=confirmed.periodEnd
      ? new Date(confirmed.periodEnd).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"})
      : "";
    return <section role="status" aria-label="Payment confirmed" data-testid="payment-confirmed" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-slate-800 space-y-3 break-words">
      <h2 className="font-bold">Payment received</h2>
      <p>
        {confirmed.planName?`${confirmed.planName} is active.`:"Your plan is active."}
        {endDate?` Access runs to ${endDate}.`:""}
      </p>
      <p className="text-xs break-all">Order: {payment.orderId}</p>
      <a className="underline" href="/settings?tab=billing">See your plan in settings</a>
    </section>;
  }

  return <section role="status" aria-label="Payment processing" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-slate-800 space-y-3 break-words">
    <h2 className="font-bold">Payment confirmation pending</h2>
    <p>Your payment has not been confirmed yet. Do not pay again while we check. Access is added only after payment is confirmed.</p>
    <p>If you were debited, keep your payment reference. You can check the same payment again without making another charge.</p>
    <p className="text-xs break-all">Order: {payment.orderId}<br/>Payment: {payment.paymentId}</p>
    {exhausted && (
      <p data-testid="payment-not-received" className="text-xs text-amber-900">
        We have not received confirmation of this payment yet. Keep order {payment.orderId} and check again in a few minutes, or contact support with these references.
      </p>
    )}
    <div className="flex flex-wrap items-center gap-3"><button type="button" disabled={checking} onClick={check} className="rounded-lg bg-blue-600 px-4 py-3 text-white font-semibold disabled:opacity-50">{checking?'Checking payment...':'Check payment status'}</button><a className="underline" href="/settings?tab=billing">Payment history</a></div>
    <p className="text-xs">If confirmation is still pending, contact <a className="underline" href="mailto:support@careermonke.com">support@careermonke.com</a> with these references. This page does not retry the charge.</p>
  </section>;
}
