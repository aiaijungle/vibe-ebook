import { paypalDirectorPaidPeriod } from "../_shared/studio-director-paypal-proof.ts";
// 레마 결제 — 기본은 PayPal(USD, 1회 충전 + 월 구독).
// 토스페이먼츠(KRW)·Stripe(USD/JPY)는 키를 넣을 때만 켜진다.
//
// POST {action:"paypal-sub-plan", planId} → PayPal 플랜 ID (없으면 자동 생성). 월·연 구독 모두
// POST {action:"paypal-sub-confirm", subscriptionId} / {action:"paypal-sub-cancel"}
// POST ?webhook=paypal                                 (PayPal 서명 검증 + 본문 불신, PayPal API로 재조회)
// POST ?webhook=toss                                   (결제 취소·환불 → 토스 API로 재조회 후 크레딧 회수)
// GET                         → 패키지·구독 플랜·사용 가능한 결제 수단
// POST {action:"paypal-create"|"create", packageId}  / {action:"paypal-capture"|"capture", orderId}
// POST {action:"toss-create", packageId}              / {action:"toss-confirm", paymentKey, orderId, amount}
// POST {action:"stripe-checkout", packageId|planId, currency, lang} → {url}
// POST {action:"stripe-confirm", sessionId}           (웹훅이 늦을 때 대비, 1회 충전만)
// POST {action:"stripe-portal"}                        → 구독 관리 페이지 URL
// POST ?webhook=stripe                                 (Stripe 서명 검증)
//
// 시크릿: PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAYPAL_ENV=live|sandbox, PAYPAL_WEBHOOK_ID (없으면 PayPal 웹훅 거부)
//         TOSS_CLIENT_KEY, TOSS_SECRET_KEY
//         STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// 배포:   supabase functions deploy studio-pay --no-verify-jwt   (사용자 인증은 함수 안에서)

// 운영 출처만 허용. 로컬 개발·테스트 출처는 STUDIO_DEV_ORIGINS(쉼표 구분)로만 켠다
const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "https://rhemastudio.ai", "https://www.rhemastudio.ai",
  ...(Deno.env.get("STUDIO_DEV_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter((s) => /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(s))]);
const STUDIO_URL: Record<string, string> = {
  "https://aiaijungle.github.io": "https://aiaijungle.github.io/vibe-ebook/studio/",
  "https://rhemastudio.ai": "https://rhemastudio.ai/",
  "https://www.rhemastudio.ai": "https://rhemastudio.ai/",
  "http://localhost:8000": "http://localhost:8000/studio/",
  "http://127.0.0.1:8000": "http://127.0.0.1:8000/studio/",
};

// 통화별 가격. 크레딧 수는 같고 가격만 다르다.
// 가격 원칙은 비공개 운영 문서에 있다.
const PACKAGES = [
  { id: "starter", credits: 300, price: { USD: "6.00", KRW: "8900", JPY: "900" } },
  { id: "creator", credits: 1000, price: { USD: "19.00", KRW: "25900", JPY: "2800" }, badge: "popular" },
  { id: "studio", credits: 3500, price: { USD: "55.00", KRW: "72900", JPY: "8100" }, badge: "best" },
];
const PLANS = [
  // 구독은 1회 충전보다 크레딧 단가가 낮게
  { id: "monthly-basic", interval: "month", credits: 700, price: { USD: "12.00", JPY: "1700" } },
  { id: "monthly-pro", interval: "month", credits: 2200, price: { USD: "35.00", JPY: "5000" }, badge: "popular" },
  // 연간: 1년치 크레딧을 결제할 때 한 번에 지급
  { id: "yearly-basic", interval: "year", credits: 7600, price: { USD: "120.00", JPY: "18000" } },
  { id: "yearly-pro", interval: "year", credits: 21400, price: { USD: "336.00", JPY: "50400" }, badge: "best" },
];
type Currency = "USD" | "KRW" | "JPY";
const LANGS = ["ko", "en", "ja", "zh", "es"];   // 화면 언어 (결제 후 같은 언어로 돌아오게)
const ZERO_DECIMAL = new Set(["KRW", "JPY"]);
const minorUnits = (amount: string, cur: string) => ZERO_DECIMAL.has(cur) ? Math.round(Number(amount)) : Math.round(Number(amount) * 100);
const majorUnits = (minor: unknown, cur: string) => ZERO_DECIMAL.has(cur.toUpperCase()) ? String(Number(minor)) : (Number(minor) / 100).toFixed(2);

const env = (k: string) => Deno.env.get(k) ?? "";
const paypalBase = () => env("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
const has = { paypal: () => !!(env("PAYPAL_CLIENT_ID") && env("PAYPAL_SECRET")), toss: () => !!(env("TOSS_CLIENT_KEY") && env("TOSS_SECRET_KEY")), stripe: () => !!env("STRIPE_SECRET_KEY") };

function json(origin: string, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Cache-Control": "no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff",
    },
  });
}

async function db(path: string, method = "GET", body?: unknown, prefer?: string) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const res = await fetch(env("SUPABASE_URL") + path, {
    method,
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error("db " + res.status + " " + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}
const completePayment = (orderId: string) => db("/rest/v1/rpc/studio_complete_payment", "POST", { p_order: orderId });
// 환불·지불 거절: 지급한 크레딧(첫 결제 보너스 포함)을 잔액 안에서 회수. 결제 1건당 한 번
const revokePayment = (orderId: string, reason: string) => db("/rest/v1/rpc/studio_revoke_payment", "POST", { p_order: orderId, p_reason: reason });

async function currentUser(req: Request): Promise<{ id: string; email: string } | null> {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env("SUPABASE_ANON_KEY") }, signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const u = await res.json().catch(() => null);
  return typeof u?.id === "string" ? { id: u.id, email: String(u.email ?? "") } : null;
}

// ── PayPal
async function paypalToken(): Promise<string> {
  const res = await fetch(paypalBase() + "/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(env("PAYPAL_CLIENT_ID") + ":" + env("PAYPAL_SECRET")), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials", signal: AbortSignal.timeout(10000),
  });
  const d = await res.json();
  if (!res.ok || !d.access_token) throw new Error("paypal token " + res.status);
  return d.access_token;
}

// ── Stripe
async function stripe(path: string, params?: Record<string, string>, method = params ? "POST" : "GET") {
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method,
    headers: { Authorization: "Bearer " + env("STRIPE_SECRET_KEY"), "Content-Type": "application/x-www-form-urlencoded" },
    body: params ? new URLSearchParams(params).toString() : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const d = await res.json();
  if (!res.ok) throw new Error("stripe " + res.status + " " + (d?.error?.message ?? ""));
  return d;
}
async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export async function verifyStripeSignature(payload: string, header: string, secret: string, now = Date.now()): Promise<boolean> {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]).filter((p) => p.length === 2 && p[0] === "t"));
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > 300) return false;
  const expected = await hmacHex(secret, t + "." + payload);
  return header.split(",").some((p) => p.startsWith("v1=") && safeEqual(p.slice(3), expected));
}

async function recordPayment(user: string, provider: string, orderId: string, packageId: string, amount: string, currency: string, credits: number) {
  await db("/rest/v1/studio_payments?on_conflict=order_id", "POST", { user_id: user, provider, order_id: orderId, package_id: packageId, amount, currency, credits },
    "resolution=ignore-duplicates");
}

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
async function handleStripeWebhook(req: Request): Promise<Response> {
  const payload = await req.text();
  if (!env("STRIPE_WEBHOOK_SECRET") || !(await verifyStripeSignature(payload, req.headers.get("stripe-signature") ?? "", env("STRIPE_WEBHOOK_SECRET")))) {
    return json("null", { error: "bad_signature" }, 400);
  }
  const ev = JSON.parse(payload);
  const o: Row = ev.data?.object ?? {};
  if (ev.type === "checkout.session.completed") {
    const user = o.client_reference_id ?? o.metadata?.user;
    if (o.mode === "payment" && o.payment_status === "paid") {
      await recordPayment(user, "stripe", o.id, o.metadata?.package, majorUnits(o.amount_total, String(o.currency)), String(o.currency).toUpperCase(), Number(o.metadata?.credits));
      await completePayment(o.id);
    } else if (o.mode === "subscription" && o.subscription) {
      await db("/rest/v1/studio_subscriptions?on_conflict=subscription_id", "POST", {
        user_id: user, provider: "stripe", subscription_id: o.subscription, customer_id: o.customer, plan_id: o.metadata?.plan, status: "active",
      }, "resolution=merge-duplicates");
    }
  } else if (ev.type === "invoice.paid" || ev.type === "invoice.payment_succeeded") {
    const subId = o.subscription ?? o.parent?.subscription_details?.subscription;
    if (subId) {
      const [sub] = await db("/rest/v1/studio_subscriptions?subscription_id=eq." + encodeURIComponent(subId) + "&select=user_id,plan_id");
      const meta = o.subscription_details?.metadata ?? o.parent?.subscription_details?.metadata ?? o.lines?.data?.[0]?.metadata ?? {};
      const user = sub?.user_id ?? meta.user;
      const planId = sub?.plan_id ?? meta.plan;
      const plan = PLANS.find((p) => p.id === planId);
      if (user && plan) {
        await recordPayment(user, "stripe", o.id, plan.id, majorUnits(o.amount_paid, String(o.currency)), String(o.currency).toUpperCase(), plan.credits);
        await completePayment(o.id);
        const end = o.lines?.data?.[0]?.period?.end;
        await db("/rest/v1/studio_subscriptions?subscription_id=eq." + encodeURIComponent(subId), "PATCH",
          { status: "active", updated_at: new Date().toISOString(), ...(end ? { current_period_end: new Date(end * 1000).toISOString() } : {}) });
      }
    }
  } else if ((ev.type === "charge.refunded" && o.refunded === true) || ev.type === "charge.dispute.created") {
    const charge: Row = ev.type === "charge.refunded" ? o : await stripe("charges/" + encodeURIComponent(String(o.charge ?? "")));
    const reason = ev.type === "charge.refunded" ? "refund" : "dispute";
    if (charge.invoice) await revokePayment(String(charge.invoice), reason);
    else if (charge.payment_intent) {
      const ss = await stripe("checkout/sessions?limit=1&payment_intent=" + encodeURIComponent(String(charge.payment_intent)));
      if (ss.data?.[0]?.id) await revokePayment(ss.data[0].id, reason);
    }
  } else if (ev.type === "customer.subscription.updated" || ev.type === "customer.subscription.deleted") {
    await db("/rest/v1/studio_subscriptions?subscription_id=eq." + encodeURIComponent(o.id), "PATCH", {
      status: ev.type === "customer.subscription.deleted" ? "canceled" : o.status, updated_at: new Date().toISOString(),
      ...(o.current_period_end ? { current_period_end: new Date(o.current_period_end * 1000).toISOString() } : {}),
    });
  }
  return json("null", { received: true });
}

// ── PayPal 월 구독
// 상품·플랜·웹훅은 처음 쓸 때 PayPal에 자동으로 만들고 ID를 studio_settings에 저장한다.
// 크레딧 지급은 항상 PayPal API로 다시 조회한 결제(sale) 기준이며, 결제 ID당 한 번만 지급한다.
async function setting(key: string): Promise<string | null> {
  const rows = await db("/rest/v1/studio_settings?key=eq." + encodeURIComponent(key) + "&select=value");
  return rows?.[0]?.value ?? null;
}
async function saveSetting(key: string, value: string) {
  await db("/rest/v1/studio_settings?on_conflict=key", "POST", { key, value }, "resolution=merge-duplicates");
}
const ppKey = (k: string) => "paypal:" + (env("PAYPAL_ENV") === "live" ? "live" : "sandbox") + ":" + k;
async function pp(path: string, method = "GET", body?: unknown, requestId?: string): Promise<{ ok: boolean; status: number; data: Row }> {
  const token = await paypalToken();
  const res = await fetch(paypalBase() + path, {
    method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Prefer: "return=representation", ...(requestId ? { "PayPal-Request-Id": requestId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, data: text ? JSON.parse(text) : {} };
}
async function ensurePayPalPlan(plan: typeof PLANS[number]): Promise<string> {
  const planKey = "plan:" + plan.id + ":" + plan.price.USD + ":" + plan.credits;   // 가격·크레딧이 바뀌면 새 PayPal 플랜
  const saved = await setting(ppKey(planKey));
  if (saved) {
    await saveSetting(ppKey("planid:" + saved), plan.id);
    return saved;
  }
  let product = await setting(ppKey("product"));
  if (!product) {
    const r = await pp("/v1/catalogs/products", "POST", { name: "Rhema credits", type: "SERVICE", category: "SOFTWARE" }, "rhema-studio-product-credits-v1");
    if (!r.ok) throw new Error("paypal product " + r.status);
    product = String(r.data.id);
    await saveSetting(ppKey("product"), product);
  }
  const r = await pp("/v1/billing/plans", "POST", {
    product_id: product, name: `Rhema ${plan.credits} credits / ${plan.interval}`, status: "ACTIVE",
    billing_cycles: [{ frequency: { interval_unit: plan.interval === "year" ? "YEAR" : "MONTH", interval_count: 1 }, tenure_type: "REGULAR", sequence: 1, total_cycles: 0,
      pricing_scheme: { fixed_price: { value: plan.price.USD, currency_code: "USD" } } }],
    payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 1 },
  }, `rhema:${plan.id}:${plan.price.USD}:${plan.credits}`);
  if (!r.ok) throw new Error("paypal plan " + r.status);
  await saveSetting(ppKey(planKey), String(r.data.id));
  await saveSetting(ppKey("planid:" + r.data.id), plan.id);
  return String(r.data.id);
}
const requiredPayPalSubscriptionEvents = ["PAYMENT.SALE.COMPLETED", "BILLING.SUBSCRIPTION.ACTIVATED",
  "BILLING.SUBSCRIPTION.CANCELLED", "BILLING.SUBSCRIPTION.SUSPENDED", "BILLING.SUBSCRIPTION.EXPIRED",
  "PAYMENT.SALE.REFUNDED", "PAYMENT.SALE.REVERSED"];
async function validatePayPalSubscriptionWebhook(): Promise<boolean> {
  const id = env("PAYPAL_WEBHOOK_ID");
  if (!id) return false;
  const webhook = await pp("/v1/notifications/webhooks/" + encodeURIComponent(id));
  const eventTypes = Array.isArray(webhook.data?.event_types) ? webhook.data.event_types : [];
  return webhook.ok && webhook.data.id === id &&
    webhook.data.url === env("SUPABASE_URL") + "/functions/v1/studio-pay?webhook=paypal" &&
    (eventTypes.some((e: Row) => e.name === "*") ||
      requiredPayPalSubscriptionEvents.every((name) => eventTypes.some((e: Row) => e.name === name)));
}
const ppStatus = (s: string) => s === "ACTIVE" ? "active" : s === "CANCELLED" ? "canceled" : String(s || "").toLowerCase();

// 구독 상태를 PayPal에서 다시 읽어 DB에 반영하고, 완료된 결제마다 크레딧을 한 번 지급한다
function directorPayPalMode() {
  const gate = env("STUDIO_PAYPAL_DIRECTOR_EVIDENCE");
  const envMode = env("PAYPAL_ENV");
  return envMode === "live" && gate === "live" ? "live" :
    envMode === "sandbox" && gate === "sandbox" ? "sandbox" : null;
}
async function syncPayPalSubscription(subId: string, expectUser?: string,
  saleHint?: { id: string; time: string; event?: Row; providerSale?: Row }): Promise<Row | null> {
  const r = await pp("/v1/billing/subscriptions/" + encodeURIComponent(subId));
  if (r.status === 404 && !saleHint) return null;
  if (!r.ok) throw new Error("paypal subscription lookup unavailable");
  const s = r.data, user = String(s.custom_id ?? "");
  if (s.id !== subId || !user || (expectUser && user !== expectUser)) return null;
  const planId = await setting(ppKey("planid:" + s.plan_id));
  const plan = PLANS.find((p) => p.id === planId);
  if (!plan) return null;
  await db("/rest/v1/studio_subscriptions?on_conflict=subscription_id", "POST", {
    user_id: user, provider: "paypal", subscription_id: s.id, customer_id: s.subscriber?.payer_id ?? null, plan_id: plan.id,
    status: ppStatus(s.status), current_period_end: s.status === "CANCELLED" ? null : s.billing_info?.next_billing_time ?? null, updated_at: new Date().toISOString(),
  }, "resolution=merge-duplicates");
  // The provider settlement ID, not the subscription status, grants credits.
  // For webhooks query a narrow window around the specific sale (including late deliveries).
  // Interactive reconciliation checks recent history without depending on the subscription age.
  if (saleHint || expectUser) {
    const moment = saleHint ? Date.parse(saleHint.time) : Date.now();
    if (!Number.isFinite(moment)) throw new Error("paypal settlement timestamp unavailable");
    const day = 86400000;
    const start = new Date(moment - (saleHint ? day : 31 * day)).toISOString();
    const end = new Date(saleHint ? Math.min(Date.now() + 60000, moment + day) : Date.now() + 60000).toISOString();
    const tx = await pp(`/v1/billing/subscriptions/${encodeURIComponent(s.id)}/transactions?start_time=${encodeURIComponent(start)}&end_time=${encodeURIComponent(end)}`);
    if (!tx.ok) throw new Error("paypal transactions lookup unavailable");
    const transactions = Array.isArray(tx.data.transactions) ? tx.data.transactions : [];
    const matched = saleHint ? transactions.find((t: Row) => t.id === saleHint.id) : null;
    if (saleHint && (!matched || !["COMPLETED", "REFUNDED", "PARTIALLY_REFUNDED", "DECLINED", "FAILED"].includes(matched.status))) {
      throw new Error("paypal settlement not yet reconciled");
    }
    for (const t of (saleHint ? [matched] : transactions)) {
      if (t.status !== "COMPLETED" || !/^[A-Z0-9]{8,40}$/.test(String(t.id ?? ""))) continue;
      const amount = t.amount_with_breakdown?.gross_amount;
      if (!amount || amount.currency_code !== "USD" || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(amount.value)) ||
          minorUnits(amount.value, "USD") !== minorUnits(plan.price.USD, "USD")) {
        console.error("paypal subscription settlement price mismatch", t.id, plan.id);
        if (saleHint) throw new Error("paypal settlement price mismatch");
        continue;
      }
      await recordPayment(user, "paypal", "pp:" + t.id, plan.id, String(amount.value), "USD", plan.credits);
      await completePayment("pp:" + t.id);
      const mode = directorPayPalMode();
      if (mode && saleHint?.event && saleHint.providerSale && plan.interval === "month") {
        const proof = paypalDirectorPaidPeriod({env: mode, sandboxOnly: mode === "sandbox",
          verifiedVia: "signed-webhook", event: saleHint.event, providerSale: saleHint.providerSale,
          providerSubscription: s, providerTransaction: t, plan: {id:plan.id, monthlyUsd:plan.price.USD} });
        if (proof) await db("/rest/v1/rpc/studio_paypal_record_director_period", "POST", proof);
      }
    }
  }
  return { user, plan: plan.id, status: ppStatus(s.status) };
}

// PayPal 웹훅 서명: PayPal verify-webhook-signature API로 확인한다 (PAYPAL_WEBHOOK_ID 필수).
// 본문은 받은 그대로(원문 문자열) 넘긴다. 다시 직렬화하면 숫자·순서가 바뀌어 검증이 실패할 수 있다.
export async function verifyPayPalWebhook(headers: Headers, rawBody: string, webhookId: string): Promise<boolean> {
  const h = (k: string) => headers.get(k) ?? "";
  const fields = { auth_algo: h("paypal-auth-algo"), cert_url: h("paypal-cert-url"), transmission_id: h("paypal-transmission-id"),
    transmission_sig: h("paypal-transmission-sig"), transmission_time: h("paypal-transmission-time"), webhook_id: webhookId };
  if (!webhookId || Object.values(fields).some((v) => !v)) return false;
  try { const o = JSON.parse(rawBody); if (!o || typeof o !== "object" || Array.isArray(o)) return false; } catch { return false; }
  const token = await paypalToken();
  const res = await fetch(paypalBase() + "/v1/notifications/verify-webhook-signature", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(fields).slice(0, -1) + ',"webhook_event":' + rawBody + "}", signal: AbortSignal.timeout(15000),
  });
  const d = await res.json().catch(() => ({}));
  return res.ok && d?.verification_status === "SUCCESS";
}

async function handlePayPalWebhook(req: Request): Promise<Response> {
  // 1) 서명 확인 (PAYPAL_WEBHOOK_ID 가 없으면 받지 않는다: 503 → PayPal이 나중에 재전송)
  // 2) 그래도 본문은 믿지 않는다: 이벤트가 가리키는 구독·결제를 PayPal API로 직접 확인한다
  if (!env("PAYPAL_WEBHOOK_ID")) { console.error("paypal webhook rejected: PAYPAL_WEBHOOK_ID not set"); return json("null", { error: "webhook_not_configured" }, 503); }
  const raw = await req.text();
  if (!(await verifyPayPalWebhook(req.headers, raw, env("PAYPAL_WEBHOOK_ID")))) return json("null", { error: "bad_signature" }, 400);
  const ev = JSON.parse(raw);
  const res: Row = ev?.resource ?? {};
  let subId = "";
  let saleHint: { id: string; time: string; event?: Row; providerSale?: Row } | undefined;
  if (ev?.event_type === "PAYMENT.SALE.COMPLETED" && /^[A-Z0-9]{8,40}$/.test(String(res.id ?? ""))) {
    const sale = await pp("/v1/payments/sale/" + res.id);
    if (!sale.ok) throw new Error("paypal sale lookup unavailable");
    if (sale.data.id === res.id && sale.data.state === "completed") {
      // The verified webhook may supply the agreement identifier if omitted by the Sale API.
      // The authoritative agreement transactions must still contain this exact sale before granting.
      subId = String(sale.data.billing_agreement_id ?? res.billing_agreement_id ?? "");
      saleHint = { id: res.id, time: String(sale.data.create_time ?? ev.create_time ?? ""), event: ev, providerSale: sale.data };
    }
  } else if (String(ev?.event_type ?? "").startsWith("BILLING.SUBSCRIPTION.")) {
    subId = String(res.id ?? "");
  }
  if (/^I-[A-Z0-9]{6,40}$/.test(subId)) await syncPayPalSubscription(subId, undefined, saleHint);
  await handlePayPalRefund(String(ev?.event_type ?? ""), res, String(ev?.id ?? ""));
  return json("null", { received: true });
}

// 환불·지불 거절도 본문을 믿지 않고 PayPal에서 다시 조회한 상태로만 회수한다
function paypalLinkedId(resource: Row, family: "capture" | "order"): string {
  const pattern = family === "capture" ? /^\/v2\/payments\/captures\/([A-Z0-9]{5,40})$/ : /^\/v2\/checkout\/orders\/([A-Z0-9]{5,40})$/;
  for (const link of Array.isArray(resource.links) ? resource.links : []) {
    if (link?.rel !== "up" || typeof link.href !== "string") continue;
    // Parse the identifier only; REST lookups always use the configured API host.
    const path = /^https:\/\/api(?:-m)?\.(?:sandbox\.)?paypal\.com(\/[^?#]+)$/.exec(link.href)?.[1];
    const match = path ? pattern.exec(path) : null;
    if (match) return match[1];
  }
  return "";
}
async function reconcilePayPalCapture(type: string, resource: Row, get: typeof pp,
  findPayment: (orderId: string) => Promise<Row | undefined>,
  revoke: (orderId: string, reason: string) => Promise<unknown>) {
  const id = (x: unknown) => typeof x === "string" && /^[A-Z0-9]{5,40}$/.test(x) ? x : "";
  const getVerified = async (path: string, expectedId: string) => {
    const result = await get(path);
    if (result.status === 429 || result.status >= 500 || result.status === 401 || result.status === 403) throw new Error("paypal reconciliation lookup unavailable");
    return result.ok && result.data?.id === expectedId ? result.data : null;
  };
  let captureId = id(resource.id);
  if (!captureId) return;
  if (type === "PAYMENT.CAPTURE.REFUNDED") {
    const refund = await getVerified("/v2/payments/refunds/" + captureId, captureId);
    if (refund?.status !== "COMPLETED") return;
    captureId = id(refund.supplementary_data?.related_ids?.capture_id) || paypalLinkedId(refund, "capture");
    if (!captureId) return;
  }
  const capture = await getVerified("/v2/payments/captures/" + captureId, captureId);
  const required = type === "PAYMENT.CAPTURE.REFUNDED" ? "REFUNDED" : "REVERSED";
  if (capture?.status !== required) return;
  const orderId = id(capture.supplementary_data?.related_ids?.order_id) || paypalLinkedId(capture, "order");
  if (!orderId) return;
  const order = await getVerified("/v2/checkout/orders/" + orderId, orderId);
  const units = order?.purchase_units;
  const captures = units?.[0]?.payments?.captures;
  if (units?.length !== 1 || captures?.length !== 1 || captures[0].id !== captureId) return;
  const pay = await findPayment(orderId);
  if (!pay || pay.provider !== "paypal" || pay.status !== "COMPLETED" ||
      capMismatch(capture.amount, pay) || capMismatch(captures[0].amount, pay) || units[0].custom_id !== pay.user_id) return;
  await revoke(orderId, required.toLowerCase());

  function capMismatch(amount: Row | undefined, payment: Row) {
    return amount?.currency_code !== payment.currency || amount?.value !== payment.amount;
  }
}

async function handlePayPalRefund(type: string, res: Row, signedEventId = "") {
  if (type === "PAYMENT.SALE.REFUNDED" || type === "PAYMENT.SALE.REVERSED") {   // 구독 결제
    const saleId = String(type.endsWith("REFUNDED") ? res.sale_id ?? "" : res.id ?? "");
    if (!/^[A-Z0-9]{8,40}$/.test(saleId)) return;
    const sale = await pp("/v1/payments/sale/" + saleId);

    if (!sale.ok) throw new Error("paypal subscription refund lookup unavailable");
    if (directorPayPalMode() && /^[A-Za-z0-9_-]{8,120}$/.test(signedEventId) && sale.data.id === saleId &&
        ["refunded","partially_refunded","reversed"].includes(String(sale.data.state))) {
      const revoked = await db("/rest/v1/rpc/studio_paypal_revoke_director_period", "POST", {
        p_payment_order_id: "pp:" + saleId, p_event_id: signedEventId
      });
      if (revoked !== true) throw new Error("director refund revocation not confirmed");
    }
    if (sale.data.id === saleId && ["refunded", "reversed"].includes(String(sale.data.state))) {
      await revokePayment("pp:" + saleId, String(sale.data.state));
    }
  } else if (type === "PAYMENT.CAPTURE.REFUNDED" || type === "PAYMENT.CAPTURE.REVERSED") {   // 1회 충전
    await reconcilePayPalCapture(type, res, pp, async (orderId) => {
      const [pay] = await db("/rest/v1/studio_payments?order_id=eq." + orderId +
        "&provider=eq.paypal&status=eq.COMPLETED&select=provider,status,user_id,amount,currency");
      return pay;
    }, revokePayment);
  }
}

// ── 토스 결제 취소·환불 웹훅 (PAYMENT_STATUS_CHANGED). 토스 결제 웹훅은 서명이 없으므로
// 본문에서는 주문 ID만 쓰고, 상태는 시크릿 키로 토스 API에 다시 조회해 확인한다.
// 전체 취소(CANCELED)만 자동 회수한다(잔액 안에서, 결제 1건당 한 번: studio_revoke_payment 멱등).
// 부분 취소(PARTIAL_CANCELED)는 크레딧 전체를 거두면 고객에게 불리하므로 자동 회수하지 않고 로그만 남긴다 → 운영자가 비율 조정.
async function handleTossWebhook(req: Request): Promise<Response> {
  const ev = await req.json().catch(() => ({}));
  const orderId = String(ev?.data?.orderId ?? "");
  if (!/^vs[0-9a-f]{32}$/.test(orderId)) return json("null", { received: true });
  const [pay] = await db("/rest/v1/studio_payments?order_id=eq." + orderId + "&provider=eq.toss&select=status");
  if (pay?.status !== "COMPLETED") return json("null", { received: true });   // 모르는 주문·미지급·이미 회수: 무시
  const res = await fetch("https://api.tosspayments.com/v1/payments/orders/" + orderId, {
    headers: { Authorization: "Basic " + btoa(env("TOSS_SECRET_KEY") + ":") }, signal: AbortSignal.timeout(15000),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("toss lookup " + res.status);
  if (d.orderId === orderId && d.status === "CANCELED") await revokePayment(orderId, "toss_canceled");
  else if (d.orderId === orderId && d.status === "PARTIAL_CANCELED") console.warn("toss partial cancel needs manual review", orderId);
  return json("null", { received: true });
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  if (url.searchParams.get("webhook") === "toss" && req.method === "POST") {
    try { return has.toss() ? await handleTossWebhook(req) : json("null", { received: false }, 503); } catch (e) {
      console.error("toss webhook error", e instanceof Error ? e.message : e);
      return json("null", { error: "unavailable" }, 500);
    }
  }
  if (url.searchParams.get("webhook") === "paypal" && req.method === "POST") {
    try { return has.paypal() ? await handlePayPalWebhook(req) : json("null", { received: false }, 503); } catch (e) {
      console.error("paypal webhook error", e instanceof Error ? e.message : e);
      return json("null", { error: "unavailable" }, 500);
    }
  }
  if (url.searchParams.get("webhook") === "stripe" && req.method === "POST") {
    try { return await handleStripeWebhook(req); } catch (e) {
      console.error("stripe webhook error", e instanceof Error ? e.message : e);
      return json("null", { error: "unavailable" }, 500);
    }
  }
  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });
  if (req.method === "GET") {
    return json(origin, {
      packages: PACKAGES, plans: PLANS,
      methods: { paypal: has.paypal(), toss: has.toss(), stripe: has.stripe() },
      paypalClientId: has.paypal() ? env("PAYPAL_CLIENT_ID") : null,
      paypalSubscriptionsConfigured: has.paypal() && !!env("PAYPAL_WEBHOOK_ID"),
      tossClientKey: has.toss() ? env("TOSS_CLIENT_KEY") : null,
    });
  }
  if (req.method !== "POST") return json(origin, { error: "method_not_allowed" }, 405);
  const user = await currentUser(req);
  if (!user) return json(origin, { error: "login_required" }, 401);

  let b: Row;
  try { b = JSON.parse(await req.text()); } catch { return json(origin, { error: "invalid_request" }, 400); }
  const action = b.action === "create" ? "paypal-create" : b.action === "capture" ? "paypal-capture" : String(b.action);
  const pkg = PACKAGES.find((p) => p.id === b.packageId);

  try {
    // ── PayPal (USD)
    if (action === "paypal-create" || action === "paypal-capture") {
      if (!has.paypal()) return json(origin, { error: "payments_not_configured" }, 503);
      if (action === "paypal-create") {
        if (!pkg) return json(origin, { error: "invalid_package" }, 400);
        const token = await paypalToken();
        const res = await fetch(paypalBase() + "/v2/checkout/orders", {
          method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ intent: "CAPTURE", purchase_units: [{ amount: { currency_code: "USD", value: pkg.price.USD }, description: "Rhema credits: " + pkg.credits, custom_id: user.id }] }),
          signal: AbortSignal.timeout(15000),
        });
        const order = await res.json();
        if (!res.ok || !order.id) return json(origin, { error: "payment_provider_error" }, 502);
        await recordPayment(user.id, "paypal", order.id, pkg.id, pkg.price.USD, "USD", pkg.credits);
        return json(origin, { orderId: order.id });
      }
      const orderId = String(b.orderId ?? "");
      if (!/^[A-Z0-9]{5,40}$/.test(orderId)) return json(origin, { error: "invalid_request" }, 400);
      const [pay] = await db("/rest/v1/studio_payments?order_id=eq." + orderId + "&user_id=eq." + user.id + "&select=*");
      if (!pay) return json(origin, { error: "not_found" }, 404);
      if (pay.status === "COMPLETED") return json(origin, { ok: true, already: true });
      const token = await paypalToken();
      const res = await fetch(paypalBase() + "/v2/checkout/orders/" + orderId + "/capture", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000),
      });
      const d = await res.json();
      const order = res.ok ? d : await (await fetch(paypalBase() + "/v2/checkout/orders/" + orderId, {
        headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000),
      })).json();
      const cap = order?.purchase_units?.[0]?.payments?.captures?.[0];
      if (order?.status !== "COMPLETED" || cap?.status !== "COMPLETED" || cap?.amount?.value !== pay.amount || cap?.amount?.currency_code !== pay.currency) {
        return json(origin, { error: "payment_not_completed" }, 402);
      }
      const balance = await completePayment(orderId);
      return json(origin, { ok: true, credits: pay.credits, balance });
    }

    // ── PayPal 월 구독
    if (action === "paypal-sub-plan") {
      if (!has.paypal()) return json(origin, { error: "payments_not_configured" }, 503);
      const plan = PLANS.find((p) => p.id === b.planId);
      if (!plan) return json(origin, { error: "invalid_package" }, 400);
      if (!(await validatePayPalSubscriptionWebhook())) return json(origin, { error: "subscription_webhook_not_ready" }, 503);
      const paypalPlanId = await ensurePayPalPlan(plan);
      return json(origin, { paypalPlanId, customId: user.id });
    }
    if (action === "paypal-sub-confirm") {
      if (!has.paypal()) return json(origin, { error: "payments_not_configured" }, 503);
      const sid = String(b.subscriptionId ?? "");
      if (!/^I-[A-Z0-9]{6,40}$/.test(sid)) return json(origin, { error: "invalid_request" }, 400);
      const r = await syncPayPalSubscription(sid, user.id);
      if (!r) return json(origin, { error: "not_found" }, 404);
      const [p] = await db("/rest/v1/studio_profiles?user_id=eq." + user.id + "&select=credits");
      return json(origin, { ok: true, subscription: true, status: r.status, balance: p?.credits ?? null });
    }
    if (action === "paypal-sub-cancel") {
      if (!has.paypal()) return json(origin, { error: "payments_not_configured" }, 503);
      const [sub] = await db("/rest/v1/studio_subscriptions?user_id=eq." + user.id + "&provider=eq.paypal&status=in.(active,approved,suspended)&order=created_at.desc&limit=1&select=subscription_id");
      if (!sub) return json(origin, { error: "not_found" }, 404);
      const r = await pp("/v1/billing/subscriptions/" + encodeURIComponent(sub.subscription_id) + "/cancel", "POST", { reason: "Canceled by user in Rhema" });
      if (!r.ok && r.status !== 422) return json(origin, { error: "payment_provider_error" }, 502);
      const state = await syncPayPalSubscription(sub.subscription_id, user.id);
      if (!state || state.status !== "canceled") return json(origin, { error: "cancellation_not_confirmed" }, 502);
      return json(origin, { ok: true, status: "canceled" });
    }

    // ── 토스페이먼츠 (KRW)
    if (action === "toss-create") {
      if (!has.toss()) return json(origin, { error: "payments_not_configured" }, 503);
      if (!pkg) return json(origin, { error: "invalid_package" }, 400);
      const orderId = "vs" + crypto.randomUUID().replace(/-/g, "");
      await recordPayment(user.id, "toss", orderId, pkg.id, pkg.price.KRW, "KRW", pkg.credits);
      return json(origin, { orderId, amount: Number(pkg.price.KRW), orderName: "Rhema " + pkg.credits.toLocaleString() + " credits", customerKey: user.id });
    }
    if (action === "toss-confirm") {
      if (!has.toss()) return json(origin, { error: "payments_not_configured" }, 503);
      const orderId = String(b.orderId ?? ""), paymentKey = String(b.paymentKey ?? "");
      if (!/^vs[0-9a-f]{32}$/.test(orderId) || !/^[A-Za-z0-9_-]{10,200}$/.test(paymentKey)) return json(origin, { error: "invalid_request" }, 400);
      const [pay] = await db("/rest/v1/studio_payments?order_id=eq." + orderId + "&user_id=eq." + user.id + "&select=*");
      if (!pay) return json(origin, { error: "not_found" }, 404);
      if (pay.status === "COMPLETED") return json(origin, { ok: true, already: true });
      if (String(Number(b.amount)) !== pay.amount) return json(origin, { error: "amount_mismatch" }, 400);
      const res = await fetch("https://api.tosspayments.com/v1/payments/confirm", {
        method: "POST",
        headers: { Authorization: "Basic " + btoa(env("TOSS_SECRET_KEY") + ":"), "Content-Type": "application/json" },
        body: JSON.stringify({ paymentKey, orderId, amount: Number(pay.amount) }), signal: AbortSignal.timeout(20000),
      });
      const d = await res.json();
      if (!res.ok || d.status !== "DONE" || Number(d.totalAmount) !== Number(pay.amount) || d.orderId !== orderId) {
        console.error("toss confirm failed", res.status, d?.code);
        return json(origin, { error: "payment_not_completed" }, 402);
      }
      const balance = await completePayment(orderId);
      return json(origin, { ok: true, credits: pay.credits, balance });
    }

    // ── Stripe (USD / JPY)
    if (action === "stripe-checkout") {
      if (!has.stripe()) return json(origin, { error: "payments_not_configured" }, 503);
      const cur: Currency = b.currency === "JPY" ? "JPY" : "USD";
      const lang = LANGS.includes(b.lang) ? b.lang : "en";
      const base = STUDIO_URL[origin] + "?lang=" + lang;
      const plan = PLANS.find((p) => p.id === b.planId);
      const item = plan ?? pkg;
      if (!item) return json(origin, { error: "invalid_package" }, 400);
      const p: Record<string, string> = {
        mode: plan ? "subscription" : "payment",
        client_reference_id: user.id,
        customer_email: user.email,
        locale: lang,   // Stripe 지원: ko, en, ja, zh, es
        success_url: base + "#/credits?stripe={CHECKOUT_SESSION_ID}",
        cancel_url: base + "#/credits",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": cur.toLowerCase(),
        "line_items[0][price_data][unit_amount]": String(minorUnits(item.price[cur]!, cur)),
        "line_items[0][price_data][product_data][name]": plan ? `Rhema ${plan.interval === "year" ? "yearly" : "monthly"} · ${plan.credits} credits/${plan.interval}` : `Rhema · ${item.credits} credits`,
        "metadata[user]": user.id,
        "metadata[credits]": String(item.credits),
      };
      if (plan) {
        p["line_items[0][price_data][recurring][interval]"] = plan.interval;
        p["metadata[plan]"] = plan.id;
        p["subscription_data[metadata][user]"] = user.id;
        p["subscription_data[metadata][plan]"] = plan.id;
      } else {
        p["metadata[package]"] = item.id;
      }
      const s = await stripe("checkout/sessions", p);
      return json(origin, { url: s.url });
    }
    if (action === "stripe-confirm") {
      if (!has.stripe()) return json(origin, { error: "payments_not_configured" }, 503);
      const sid = String(b.sessionId ?? "");
      if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(sid)) return json(origin, { error: "invalid_request" }, 400);
      const s = await stripe("checkout/sessions/" + sid);
      if (s.client_reference_id !== user.id) return json(origin, { error: "not_found" }, 404);
      if (s.mode === "subscription") {
        if (s.subscription) {
          await db("/rest/v1/studio_subscriptions?on_conflict=subscription_id", "POST", {
            user_id: user.id, provider: "stripe", subscription_id: s.subscription, customer_id: s.customer, plan_id: s.metadata?.plan, status: "active",
          }, "resolution=merge-duplicates");
        }
        return json(origin, { ok: true, subscription: true });
      }
      if (s.payment_status !== "paid") return json(origin, { error: "payment_not_completed" }, 402);
      await recordPayment(user.id, "stripe", s.id, s.metadata?.package, majorUnits(s.amount_total, String(s.currency)), String(s.currency).toUpperCase(), Number(s.metadata?.credits));
      const balance = await completePayment(s.id);
      return json(origin, { ok: true, credits: Number(s.metadata?.credits), balance, already: balance === null });
    }
    if (action === "stripe-portal") {
      if (!has.stripe()) return json(origin, { error: "payments_not_configured" }, 503);
      const [sub] = await db("/rest/v1/studio_subscriptions?user_id=eq." + user.id + "&customer_id=not.is.null&order=created_at.desc&limit=1&select=customer_id");
      if (!sub) return json(origin, { error: "not_found" }, 404);
      const lang = LANGS.includes(b.lang) ? b.lang : "en";
      const s = await stripe("billing_portal/sessions", { customer: sub.customer_id, return_url: STUDIO_URL[origin] + "?lang=" + lang + "#/credits" });
      return json(origin, { url: s.url });
    }
    return json(origin, { error: "invalid_request" }, 400);
  } catch (e) {
    console.error("studio-pay error", e instanceof Error ? e.message : e);
    return json(origin, { error: "unavailable" }, 503);
  }
});
