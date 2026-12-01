// 바이브 스튜디오 크레딧 결제 (PayPal)
// GET  → 패키지 목록 + PayPal client id (설정됐을 때)
// POST {action:"create", packageId}  → PayPal 주문 생성
// POST {action:"capture", orderId}   → 결제 캡처, 금액 확인, 크레딧 지급 (주문당 1회)
//
// 시크릿: PAYPAL_CLIENT_ID, PAYPAL_SECRET, PAYPAL_ENV=live|sandbox (기본 sandbox)

const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "http://localhost:8000", "http://127.0.0.1:8000"]);

const PACKAGES = [
  { id: "starter", label: "스타터", credits: 300, usd: "5.00" },
  { id: "creator", label: "크리에이터", credits: 1000, usd: "15.00", badge: "인기" },
  { id: "studio", label: "스튜디오", credits: 3500, usd: "45.00", badge: "최저 단가" },
];

const env = (k: string) => Deno.env.get(k) ?? "";
const paypalBase = () => env("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";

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

async function currentUser(req: Request): Promise<string | null> {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env("SUPABASE_ANON_KEY") }, signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const u = await res.json().catch(() => null);
  return typeof u?.id === "string" ? u.id : null;
}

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

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });
  const configured = Boolean(env("PAYPAL_CLIENT_ID") && env("PAYPAL_SECRET"));
  if (req.method === "GET") {
    return json(origin, { packages: PACKAGES, paypalClientId: configured ? env("PAYPAL_CLIENT_ID") : null });
  }
  if (req.method !== "POST") return json(origin, { error: "method_not_allowed" }, 405);
  if (!configured) return json(origin, { error: "payments_not_configured" }, 503);
  const user = await currentUser(req);
  if (!user) return json(origin, { error: "login_required" }, 401);

  let b: Record<string, unknown>;
  try { b = JSON.parse(await req.text()); } catch { return json(origin, { error: "invalid_request" }, 400); }

  try {
    if (b.action === "create") {
      const pkg = PACKAGES.find((p) => p.id === b.packageId);
      if (!pkg) return json(origin, { error: "invalid_package" }, 400);
      const token = await paypalToken();
      const res = await fetch(paypalBase() + "/v2/checkout/orders", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{
            amount: { currency_code: "USD", value: pkg.usd },
            description: "Vibe Studio credits: " + pkg.credits,
            custom_id: user,
          }],
        }),
        signal: AbortSignal.timeout(15000),
      });
      const order = await res.json();
      if (!res.ok || !order.id) return json(origin, { error: "payment_provider_error" }, 502);
      await db("/rest/v1/studio_payments", "POST", {
        user_id: user, order_id: order.id, package_id: pkg.id, amount: pkg.usd, currency: "USD", credits: pkg.credits,
      });
      return json(origin, { orderId: order.id });
    }

    if (b.action === "capture") {
      const orderId = String(b.orderId ?? "");
      if (!/^[A-Z0-9]{5,40}$/.test(orderId)) return json(origin, { error: "invalid_request" }, 400);
      const [pay] = await db("/rest/v1/studio_payments?order_id=eq." + orderId + "&user_id=eq." + user + "&select=*");
      if (!pay) return json(origin, { error: "not_found" }, 404);
      if (pay.status === "COMPLETED") return json(origin, { ok: true, already: true });

      const token = await paypalToken();
      const res = await fetch(paypalBase() + "/v2/checkout/orders/" + orderId + "/capture", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20000),
      });
      const d = await res.json();
      // 이미 캡처된 주문이면 주문 조회로 확인
      const order = res.ok ? d : await (await fetch(paypalBase() + "/v2/checkout/orders/" + orderId, {
        headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000),
      })).json();
      const cap = order?.purchase_units?.[0]?.payments?.captures?.[0];
      if (order?.status !== "COMPLETED" || cap?.status !== "COMPLETED" ||
        cap?.amount?.value !== pay.amount || cap?.amount?.currency_code !== pay.currency) {
        return json(origin, { error: "payment_not_completed" }, 402);
      }
      const balance = await db("/rest/v1/rpc/studio_complete_payment", "POST", { p_order: orderId });
      return json(origin, { ok: true, credits: pay.credits, balance });
    }
    return json(origin, { error: "invalid_request" }, 400);
  } catch (e) {
    console.error("studio-pay error", e instanceof Error ? e.message : e);
    return json(origin, { error: "unavailable" }, 503);
  }
});
