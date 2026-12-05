#!/usr/bin/env bash
# Isolated local regression test. Fake hosts, no network/real PayPal credentials or signatures.
# Run through Bash with Node.js v24+: bash supabase/functions/studio-pay/paypal-subscription.mock.sh
set -euo pipefail
dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null && pwd)"
{
cat <<'MOCK_HEADER'

import assert from "node:assert/strict";
let serve, status="ACTIVE", transfers=[], revoke=0, pendingSale, txStatus=200, webhookReady=true, settlement=new Map(), profile=20, cancelAtProvider=true;
globalThis.Deno={env:{get:k=>({PAYPAL_WEBHOOK_ID:"mock-webhook", PAYPAL_CLIENT_ID:"mock-client", PAYPAL_SECRET:"mock-secret",SUPABASE_URL:"https://db.invalid"})[k]},serve:f=>serve=f};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status});
const uid="d4da0875-4de7-40c0-9dd9-f60daa663181", subId="I-MOCK123456", originalAmount="12.00";
globalThis.fetch=async (url,opt={})=>{
 const p=new URL(url), body=JSON.parse(opt.body?.startsWith("{")?opt.body:"null");
 if(p.pathname==="/auth/v1/user")return reply({id:uid});
 if(p.pathname==="/rest/v1/studio_settings")return reply(opt.method==="POST"?null:[{value:p.searchParams.get("key").includes("planid:")?"monthly-basic":"P-MOCK"}]);
 if(p.pathname==="/rest/v1/studio_subscriptions")return reply(opt.method==="POST"?null:[{subscription_id:subId}]);
 if(p.pathname==="/rest/v1/studio_profiles")return reply([{credits:profile}]);
 if(p.pathname==="/rest/v1/studio_payments"){if(!settlement.has(body.order_id))settlement.set(body.order_id,{credits:body.credits});return reply(null);}
 if(p.pathname==="/rest/v1/rpc/studio_complete_payment"){const row=settlement.get(body.p_order);if(!row.paid){row.paid=true;profile+=row.credits;}return reply(profile);}
 if(p.pathname==="/rest/v1/rpc/studio_revoke_payment"){revoke++;const row=settlement.get(body.p_order);if(row?.paid&&!row.revoked){row.revoked=true;profile-=row.credits;}return reply(profile);}
 if(p.pathname==="/v1/oauth2/token")return reply({access_token:"mock-token"});
 if(p.pathname.includes("/notifications/webhooks/"))return reply({id:"mock-webhook",url:webhookReady?"https://db.invalid/functions/v1/studio-pay?webhook=paypal":"https://wrong.invalid",event_types:[{name:"*"}]});
 if(p.pathname.endsWith("/cancel")){if(cancelAtProvider){status="CANCELLED";return new Response(null,{status:204});}return reply({error:"bad"},422);}
 if(p.pathname.endsWith("/transactions"))return reply({transactions:transfers},txStatus);
 if(p.pathname.endsWith(subId))return reply({id:subId,custom_id:uid,plan_id:"P-MOCK",status});
 if(p.pathname.includes("/v1/payments/sale/"))return reply({id:p.pathname.split("/").at(-1),state:pendingSale?"refunded":"completed",billing_agreement_id:subId,create_time:new Date().toISOString()});
 throw Error(p.pathname);
};
const action=async (action,subscriptionId=subId)=>serve(new Request("https://db.invalid/functions/v1/studio-pay",{method:"POST",body:JSON.stringify({action,subscriptionId,planId:"monthly-basic"}),headers:{origin:"https://rhemastudio.ai",authorization:"Bearer fake-token"}}));
const t=(id, amount=originalAmount)=>({id,status:"COMPLETED",amount_with_breakdown:{gross_amount:{value:amount,currency_code:"USD"}}});

MOCK_HEADER
cat "$dir/index.ts"
cat <<'MOCK_TESTS'

assert.equal((await action("paypal-sub-plan")).status,200); webhookReady=false;
assert.equal((await action("paypal-sub-plan")).status,503);
assert.equal((await action("paypal-sub-confirm")).status,200);assert.equal(profile,20);
transfers.push(t("SBMOCK111"));let r=await action("paypal-sub-confirm");assert.equal((await r.json()).balance,720);
await action("paypal-sub-confirm");assert.equal(profile,720);
transfers.push(t("SBMOCK222"));await syncPayPalSubscription(subId,undefined,{id:"SBMOCK222",time:new Date().toISOString()});assert.equal(profile,1420);
await syncPayPalSubscription(subId,undefined,{id:"SBMOCK222",time:new Date().toISOString()});assert.equal(profile,1420);
await assert.rejects(syncPayPalSubscription(subId,undefined,{id:"NOTLISTED",time:new Date().toISOString()}),/not yet reconciled/);
transfers.push(t("BADPRICE11","13.00"));await assert.rejects(syncPayPalSubscription(subId,undefined,{id:"BADPRICE11",time:new Date().toISOString()}),/price mismatch/);assert.equal(profile,1420);
txStatus=503;await assert.rejects(syncPayPalSubscription(subId,undefined,{id:"SBMOCK222",time:new Date().toISOString()}),/lookup unavailable/);txStatus=200;
cancelAtProvider=false;assert.equal((await action("paypal-sub-cancel")).status,502);
cancelAtProvider=true;assert.equal((await action("paypal-sub-cancel")).status,200);assert.equal(status,"CANCELLED");assert.equal(profile,1420);
const unsigned=await serve(new Request("https://db.invalid/functions/v1/studio-pay?webhook=paypal",{method:"POST",body:"{}"}));assert.equal(unsigned.status,400);
pendingSale=true;await handlePayPalRefund("PAYMENT.SALE.REFUNDED",{sale_id:"SBMOCK222"});await handlePayPalRefund("PAYMENT.SALE.REFUNDED",{sale_id:"SBMOCK222"});assert.equal(revoke,2);assert.equal(profile,720);
console.log("PASS: plan gating, no grant before settlement, first cycle, exactly-once renewal mock, missing-sale retry, price rejection, provider failure, false cancel rejection, confirmed cancel, unsigned webhook rejection, repeat full-refund reconciliation");

MOCK_TESTS
} | node --input-type=module-typescript
