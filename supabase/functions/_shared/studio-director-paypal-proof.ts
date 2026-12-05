// Candidate: call only after PayPal verified the signature and a fresh provider lookup matched
// the event's sale inside that exact subscription. This is not a general webhook handler.
// The v1 subscription "next_billing_time" is not proof on its own.
// https://developer.paypal.com/api/subscriptions/v1/definitions/subscription/
// https://developer.paypal.com/api/subscriptions/v1/definitions/transaction/
type R = Record<string, any>;
const msDay = 86400000;
const ids = { sale: /^[A-Z0-9]{8,40}$/, sub: /^I-[A-Z0-9]{6,40}$/, evt: /^[A-Za-z0-9_-]{8,120}$/, user: /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i };
function usd(m: R | undefined): number | null {
  const value = m?.value, cur = m?.currency_code;
  if (cur !== "USD" || typeof value !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return null;
  const [major, minor=""] = value.split(".");
  return Number(major) * 100 + Number(minor.padEnd(2,"0"));
}
export function paypalDirectorPaidPeriod(x: {
  env: "sandbox" | "live"; verifiedVia: "signed-webhook" | "other"; sandboxOnly?: boolean;
  event: R; providerSale: R; providerSubscription: R; providerTransaction: R; plan: { id: string; monthlyUsd: string }; now?: number;
}): R | null {
  const {event:e,providerSale:sale,providerSubscription:s,providerTransaction:t,plan}=x;
  if (x.verifiedVia !== "signed-webhook" || (x.sandboxOnly ? x.env!=="sandbox" : x.env!=="live")) return null;
  if (e.event_type!=="PAYMENT.SALE.COMPLETED" || !ids.evt.test(e.id??"") || !ids.sale.test(t.id??"")
    || t.id!==e.resource?.id || sale.id!==t.id || sale.state!=="completed" || t.status!=="COMPLETED"
    || !ids.sub.test(s.id??"") || (sale.billing_agreement_id ?? e.resource?.billing_agreement_id)!==s.id
    || s.status!=="ACTIVE" || !ids.user.test(s.custom_id??"") || !plan.id || s.plan_overridden===true) return null;
  const b=s.billing_info, gross=usd(t.amount_with_breakdown?.gross_amount), lastGross=usd(b?.last_payment?.amount);
  const expected=usd({currency_code:"USD",value:plan.monthlyUsd});
  if (!expected || gross!==expected || lastGross!==expected || b?.failed_payments_count!==0
    || usd(b.outstanding_balance)!==0) return null;
  const now=x.now??Date.now(), paid=Date.parse(t.time), last=Date.parse(b.last_payment?.time), through=Date.parse(b.next_billing_time);
  if (![now,paid,last,through].every(Number.isFinite) || paid>now || through<=now
    || Math.abs(paid-last)>1000 || through-paid<26*msDay || through-paid>32*msDay) return null;
  return {p_payment_order_id:"pp:"+t.id,p_event_id:e.id,p_subscription_id:s.id,p_user:s.custom_id,p_plan_id:plan.id,
    p_paid_from:new Date(paid).toISOString(),p_paid_through:new Date(through).toISOString()};
}
