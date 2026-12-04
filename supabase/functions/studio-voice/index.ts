// 레마 음성 입력 — 브라우저 음성인식이 없는 곳(파이어폭스·일부 앱 브라우저)에서 녹음한 소리를 글자로 바꾼다.
// POST {audio: "data:audio/webm;base64,...", lang: "ko"} → {text}
// · 로그인한 회원만, 1분에 10번까지, 길이 약 60초(3MB)까지
// · 녹음은 글자로 바꾸는 데만 쓰고 저장하지 않는다 (fal.ai Wizper = Whisper v3로 보내고 끝)
// 시크릿: FAL_KEY. SUPABASE_URL / SUPABASE_ANON_KEY 는 플랫폼이 넣어 준다.

const env = (k: string) => Deno.env.get(k) ?? "";
const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "https://rhemastudio.ai", "https://www.rhemastudio.ai",
  ...(env("STUDIO_DEV_ORIGINS")).split(",").map((s) => s.trim()).filter((s) => /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(s))]);
const LANGS = new Set(["ko", "en", "ja", "zh", "es"]);
const MAX_B64 = 4_000_000;   // base64 4MB ≈ 원본 3MB
const perMin = new Map<string, { start: number; count: number }>();

function json(origin: string, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Cache-Control": "no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff",
    },
  });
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

function underLimit(user: string): boolean {
  const now = Date.now(), u = perMin.get(user);
  if (!u || now - u.start >= 60000) { perMin.set(user, { start: now, count: 1 }); return true; }
  return ++u.count <= 10;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });
  if (req.method !== "POST") return json(origin, { error: "method_not_allowed" }, 405);
  const user = await currentUser(req);
  if (!user) return json(origin, { error: "login_required" }, 401);
  if (!env("FAL_KEY")) return json(origin, { error: "not_configured" }, 503);
  if (!underLimit(user)) return json(origin, { error: "rate_limited" }, 429);

  const b = await req.json().catch(() => ({}));
  const audio = String(b?.audio ?? "");
  if (audio.length > MAX_B64) return json(origin, { error: "too_long" }, 413);
  if (!/^data:audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)(;codecs=[\w.]+)?;base64,[A-Za-z0-9+/=]+$/.test(audio)) return json(origin, { error: "invalid_request" }, 400);
  const lang = LANGS.has(String(b?.lang)) ? String(b.lang) : "ko";

  try {
    const res = await fetch("https://fal.run/fal-ai/wizper", {
      method: "POST",
      headers: { Authorization: "Key " + env("FAL_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ audio_url: audio, task: "transcribe", language: lang, chunk_level: "segment" }),
      signal: AbortSignal.timeout(60000),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("wizper failed", res.status, JSON.stringify(d).slice(0, 300));
      return json(origin, { error: "transcribe_failed" }, 502);
    }
    const text = String(d?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
    return json(origin, { text });
  } catch (e) {
    console.error("wizper error", e instanceof Error ? e.message : e);
    return json(origin, { error: "transcribe_failed" }, 502);
  }
});
