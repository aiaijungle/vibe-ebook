// Standalone checkout quote contract. Not connected to production checkout.
function checkoutQuote({balance,quote,catalog,now}) {
 const validInt=n=>Number.isSafeInteger(n)&&n>=0;
 if(!validInt(balance)||!quote||!validInt(quote.credits)||quote.credits===0||typeof quote.id!=='string'||!Number.isFinite(quote.expiresAt)||!Number.isFinite(now)||quote.expiresAt<=now) return {state:'requote'};
 const need=Math.max(0,quote.credits-balance);
 if(!need)return {state:'confirm-use',debit:quote.credits,quoteId:quote.id};
 if(!catalog||catalog.checkoutLive!==true||!['KRW','USD'].includes(catalog.currency)||!((catalog.provider==='toss'&&catalog.currency==='KRW')||(catalog.provider==='paypal'&&catalog.currency==='USD'))) return {state:'checkout-unavailable',need};
 const eligible=(Array.isArray(catalog.packs)?catalog.packs:[]).filter(p=>p&&typeof p.sku==='string'&&validInt(p.credits)&&p.credits>=need&&validInt(p.amountMinor)&&p.amountMinor>0).sort((a,b)=>a.credits-b.credits||a.amountMinor-b.amountMinor);
 if(!eligible.length)return {state:'no-fitting-pack',need};
 const p=eligible[0];return {state:'offer-pack',need,offer:{sku:p.sku,credits:p.credits,currency:catalog.currency,amountMinor:p.amountMinor,provider:catalog.provider},quoteId:quote.id};
}

const assert=require("node:assert/strict");
const a={balance:20,quote:{id:"q1",credits:60,expiresAt:1000},now:100,catalog:{checkoutLive:true,currency:"USD",provider:"paypal",packs:[{sku:"creator",credits:1000,amountMinor:1900},{sku:"starter",credits:300,amountMinor:600}]}};
assert.equal(checkoutQuote(a).offer.sku,"starter");
assert.equal(checkoutQuote(a).offer.amountMinor,600);
assert.equal(checkoutQuote({...a,balance:60}).state,"confirm-use");
assert.equal(checkoutQuote({...a,now:1000}).state,"requote");
assert.equal(checkoutQuote({...a,catalog:{...a.catalog,checkoutLive:false}}).state,"checkout-unavailable");
assert.equal(checkoutQuote({...a,catalog:{...a.catalog,currency:"KRW"}}).state,"checkout-unavailable");
assert.equal(checkoutQuote({...a,quote:{...a.quote,credits:1500}}).state,"no-fitting-pack");
assert.equal(checkoutQuote({...a,quote:{...a.quote,credits:-1}}).state,"requote");
assert.equal("autoCharge" in checkoutQuote(a),false);
