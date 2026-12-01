// 바이브 스튜디오 결제 — PayPal(USD) · 토스페이먼츠(KRW) · Stripe(USD/JPY, 1회 충전 + 월 구독)
//
// GET                         → 패키지·구독 플랜·사용 가능한 결제 수단
// POST {action:"paypal-create"|"create", packageId}  / {action:"paypal-capture"|"capture", orderId}
// POST {action:"toss-create", packageId}              / {action:"toss-confirm", paymentKey, orderId, amount}
// POST {action:"stripe-checkout", packageId|planId, currency, lang} → {url}
// POST {action:"stripe-confirm", sessionId}           (웹훅이 늦을 때 대비, 1회 충전만)
// POST {action:"stripe-portal"}                        → 구독 관리 페이지 URL
// POST ?webhook=stripe                                 (Stripe 서명 검증)
//
// 시크릿: PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAYPAL_ENV=live|sandbox
//         TOSS_CLIENT_KEY, TOSS_SECRET_KEY
//         STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// 배포:   supabase functions deploy studio-pay --no-verify-jwt   (사용자 인증은 함수 안에서)

const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "http://localhost:8000", "http://127.0.0.1:8000"]);
const STUDIO_URL: Record<string, string> = {
  "https://aiaijungle.github.io": "https://aiaijungle.github.io/vibe-ebook/studio/",
  "http://localhost:8000": "http://localhost:8000/studio/",
  "http://127.0.0.1:8000": "http://127.0.0.1:8000/studio/",
};

// 통화별 가격. 크레딧 수는 같고 가격만 다르다
const PACKAGES = [
  { id: "starter", credits: 300, price: { USD: "5.00", KRW: "6900", JPY: "750" } },
  { id: "creator", credits: 1000, price: { USD: "15.00", KRW: "19900", JPY: "2200" }, badge: "popular" },
  { id: "studio", credits: 3500, price: { USD: "45.00", KRW: "59000", JPY: "6600" }, badge: "best" },
];
const PLANS = [
  { id: "monthly-basic", credits: 600, price: { USD: "9.00", JPY: "1300" } },
  { id: "monthly-pro", credits: 2000, price: { USD: "25.00", JPY: "3600" }, badge: "popular" },
];
type Currency = "USD" | "KRW" | "JPY";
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
  } else if (ev.type === "customer.subscription.updated" || ev.type === "customer.subscription.deleted") {
    await db("/rest/v1/studio_subscriptions?subscription_id=eq." + encodeURIComponent(o.id), "PATCH", {
      status: ev.type === "customer.subscription.deleted" ? "canceled" : o.status, updated_at: new Date().toISOString(),
      ...(o.current_period_end ? { current_period_end: new Date(o.current_period_end * 1000).toISOString() } : {}),
    });
  }
  return json("null", { received: true });
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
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
          body: JSON.stringify({ intent: "CAPTURE", purchase_units: [{ amount: { currency_code: "USD", value: pkg.price.USD }, description: "Vibe Studio credits: " + pkg.credits, custom_id: user.id }] }),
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

    // ── 토스페이먼츠 (KRW)
    if (action === "toss-create") {
      if (!has.toss()) return json(origin, { error: "payments_not_configured" }, 503);
      if (!pkg) return json(origin, { error: "invalid_package" }, 400);
      const orderId = "vs" + crypto.randomUUID().replace(/-/g, "");
      await recordPayment(user.id, "toss", orderId, pkg.id, pkg.price.KRW, "KRW", pkg.credits);
      return json(origin, { orderId, amount: Number(pkg.price.KRW), orderName: "Vibe Studio " + pkg.credits.toLocaleString() + " credits", customerKey: user.id });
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
      const lang = ["ko", "en", "ja"].includes(b.lang) ? b.lang : "en";
      const base = STUDIO_URL[origin] + "?lang=" + lang;
      const plan = PLANS.find((p) => p.id === b.planId);
      const item = plan ?? pkg;
      if (!item) return json(origin, { error: "invalid_package" }, 400);
      const p: Record<string, string> = {
        mode: plan ? "subscription" : "payment",
        client_reference_id: user.id,
        customer_email: user.email,
        locale: lang === "ko" ? "ko" : lang === "ja" ? "ja" : "en",
        success_url: base + "#/credits?stripe={CHECKOUT_SESSION_ID}",
        cancel_url: base + "#/credits",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": cur.toLowerCase(),
        "line_items[0][price_data][unit_amount]": String(minorUnits(item.price[cur]!, cur)),
        "line_items[0][price_data][product_data][name]": plan ? `Vibe Studio monthly · ${plan.credits} credits/month` : `Vibe Studio · ${item.credits} credits`,
        "metadata[user]": user.id,
        "metadata[credits]": String(item.credits),
      };
      if (plan) {
        p["line_items[0][price_data][recurring][interval]"] = "month";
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
      const lang = ["ko", "en", "ja"].includes(b.lang) ? b.lang : "en";
      const s = await stripe("billing_portal/sessions", { customer: sub.customer_id, return_url: STUDIO_URL[origin] + "?lang=" + lang + "#/credits" });
      return json(origin, { url: s.url });
    }
    return json(origin, { error: "invalid_request" }, 400);
  } catch (e) {
    console.error("studio-pay error", e instanceof Error ? e.message : e);
    return json(origin, { error: "unavailable" }, 503);
  }
});
