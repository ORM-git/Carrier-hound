'use client';
import React, {useEffect,useState} from 'react';
import {createClient} from '@/lib/supabase/client';
import {getRazorpayKeyMode} from '@/lib/billing/mode';
import {PLAN_PRICING, ADD_ON_PACKS} from '@/config/plans';
interface Order { id:string;provider_order_id:string|null;plan_code:string|null;addon_code:string|null;amount_paise:number;currency:string;status:string;created_at:string;paid_at:string|null;mode:string }
interface Receipt { order_reference:string;provider_payment_id:string;item:{type:string;code:string};amount_paise:number;currency:string;paid_at:string|null;mode:string;status:string }
type ReceiptState = 'loading'|'error'|Receipt;
const money=(paise:number,currency:string)=>new Intl.NumberFormat('en-IN',{style:'currency',currency}).format(paise/100);
/**
 * Row 8: an order keeps the amount it was charged at. When that amount is not today's catalog price for the same
 * item (the weekly plan used to be sold cheaper, and a promo or an intro price is not the list price either), the
 * amount needs one sentence of context or it reads as today's price. Only INR orders can be compared with the
 * INR catalog; anything else gets no note rather than a guess. No current price is printed here.
 */
function catalogPaise(order:Order):number|null{
  if(order.currency!=='INR')return null;
  if(order.plan_code&&Object.prototype.hasOwnProperty.call(PLAN_PRICING,order.plan_code)){
    return PLAN_PRICING[order.plan_code as keyof typeof PLAN_PRICING].price_paise;
  }
  if(order.addon_code){const pack=ADD_ON_PACKS.find(p=>p.code===order.addon_code);return pack?pack.price*100:null;}
  return null;
}
const PRICE_AT_TIME_NOTE="Amount charged at the time of this order; it is not today's price.";
// Explicit locale and timezone: an unqualified toLocaleString renders in whatever zone the browser or
// the build machine happens to use, so the same payment read two different ways.
const formatStamp = (value: string | number | Date) =>
  new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

export default function PaymentHistory({userId}:{userId:string}) {
  const [orders,setOrders]=useState<Order[]>([]), [loading,setLoading]=useState(true),[error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [receipts,setReceipts]=useState<Record<string,ReceiptState>>({});
  // Read-only: the server re-confirms the payment with Razorpay; nothing here can create an order or charge.
  async function viewReceipt(id:string){
    setReceipts(r=>({...r,[id]:'loading'}));
    try{
      const {data}=await createClient().auth.getSession();const token=data.session?.access_token;
      if(!token)throw new Error('no session');
      const res=await fetch(`/api/billing/razorpay/receipt?id=${encodeURIComponent(id)}`,{headers:{Authorization:`Bearer ${token}`}});
      const body=await res.json().catch(()=>null);
      if(!res.ok||!body?.receipt)throw new Error('unavailable');
      setReceipts(r=>({...r,[id]:body.receipt}));
    }catch{setReceipts(r=>({...r,[id]:'error'}));}
  }
  useEffect(()=>{let active=true;setLoading(true);setError('');setOrders([]);setReceipts({});
    (async()=>{try{
      const mode=getRazorpayKeyMode(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID);
      if(mode==='unknown')throw new Error('Payment history is unavailable right now.');
      const {data,error}=await createClient().from('payment_orders').select('id,provider_order_id,plan_code,addon_code,amount_paise,currency,status,created_at,paid_at,mode').eq('user_id',userId).eq('mode',mode).order('created_at',{ascending:false}).limit(50);
      if(error)throw error;
      if(active)setOrders(data||[]);
    }catch{if(active)setError('Could not load payment history. Try again or contact support.');}finally{if(active)setLoading(false)}})();return()=>{active=false};
  },[userId,revision]);
  return <section aria-label="Payment history" className="space-y-3 border-t border-slate-200 pt-5">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-sm text-slate-900">Payment history</h3><button type="button" disabled={loading} onClick={()=>setRevision(x=>x+1)} className="text-blue-700 text-xs font-semibold min-h-[44px] disabled:opacity-50">{loading?'Loading...':'Refresh history'}</button></div>
    <p className="text-xs text-slate-500">Latest 50 orders, including incomplete checkouts. An order is not proof of a charge or a tax invoice.</p>
    {loading?<p role="status" className="text-sm text-slate-500">Loading payment history...</p>:error?<p role="alert" className="text-sm text-red-700">{error}</p>:orders.length===0?<p className="text-sm text-slate-500">No payment orders found for this account.</p>:<ul className="space-y-3">{orders.map(order=><li key={order.id} className="rounded-xl border border-slate-200 p-4 text-sm space-y-2 break-words">
      <div className="flex flex-wrap justify-between gap-2"><span className="font-semibold">{order.plan_code?`${order.plan_code} plan`:order.addon_code?`${order.addon_code} add-on`:'Payment order'}</span><span>{money(order.amount_paise,order.currency)}</span></div>
      {(()=>{const today=catalogPaise(order);return today!==null&&today!==order.amount_paise?<p className="text-xs text-slate-600">{PRICE_AT_TIME_NOTE}</p>:null;})()}
      <p className="font-medium">{order.mode==='test'?'Test order · ':''}{({created:'Not confirmed',paid:'Paid',failed:'Failed order',expired:'Expired order'} as Record<string,string>)[order.status]||'Status unavailable'}</p>
      <p className="text-xs text-slate-500">Created: {formatStamp(order.created_at)}{order.paid_at&&<> · Paid: {formatStamp(order.paid_at)}</>}</p>
      <p className="text-xs break-all">Order reference: {order.provider_order_id||order.id}</p>
      {order.status==='created'&&<p className="text-xs text-slate-600">This order has no confirmed payment recorded. If debited, do not pay again. Refresh later or contact support with the reference.</p>}
      {order.mode==='test'&&<p className="text-xs text-slate-600">Test payments do not grant paid access.</p>}
      {order.status==='paid'&&(()=>{const r=receipts[order.id];return typeof r==='object'?<div role="region" aria-label="Payment receipt" className="rounded-lg bg-slate-50 p-3 text-xs space-y-1">
        <p className="font-semibold text-slate-900">Payment receipt{r.mode==='test'?' (test)':''}</p>
        <p>{r.item.type==='plan'?`${r.item.code} plan`:`${r.item.code} add-on`} · {money(r.amount_paise,r.currency)} · Paid</p>
        <p className="break-all">Order reference: {r.order_reference}</p>
        <p className="break-all">Payment ID: {r.provider_payment_id}</p>
        {r.paid_at&&<p>Paid: {formatStamp(r.paid_at)}</p>}
        <p className="text-slate-500">Payment confirmed with Razorpay. This is not a tax invoice.</p>
      </div>:<div><button type="button" disabled={r==='loading'} onClick={()=>viewReceipt(order.id)} className="text-blue-700 text-xs font-semibold min-h-[44px] disabled:opacity-50">{r==='loading'?'Checking payment...':'View receipt'}</button>
        {r==='error'&&<p role="alert" className="text-xs text-red-700">Receipt is unavailable right now. Try again or contact support with the order reference.</p>}</div>})()}
    </li>)}</ul>}
    <p className="text-xs text-slate-500">Paid orders can show a payment receipt confirmed with Razorpay; it is not a tax invoice. For receipt help, contact <a href="mailto:support@careermonke.com" className="underline text-blue-700">support@careermonke.com</a> with your order reference. Refund and dispute details are not shown in this list.</p>
  </section>;
}
