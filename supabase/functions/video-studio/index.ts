// 바이브 비디오 스튜디오 — fal.ai 큐 API 프록시
// 브라우저는 fal 키를 보지 못한다. 이 함수만 FAL_KEY로 모델을 호출한다.
//
// 필요한 시크릿:  supabase secrets set FAL_KEY=...            (필수)
//                supabase secrets set STUDIO_DAILY_LIMIT=10   (선택, 방문자당 하루 생성 수)
// 배포:           supabase functions deploy video-studio
//
// fal 모델 ID는 자주 바뀐다. 배포 전에 https://fal.ai/models 에서 각 ID를 확인하고 MODELS를 고칠 것.

const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "http://localhost:8000", "http://127.0.0.1:8000"]);
const FAL_QUEUE = "https://queue.fal.run/";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PROMPT = 5000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

type Mode = "t2v" | "i2v";
interface ModelSpec {
  label: string;
  endpoints: Partial<Record<Mode, string>>;
  durations: number[];
  aspects: string[];
  resolutions: string[];
  usdPerSec: number; // 화면 표시용 추정 단가
}

// 클라이언트(studio/video.html)의 MODELS와 키를 맞춘다. 서버 쪽이 기준이다.
const MODELS: Record<string, ModelSpec> = {
  "seedance-pro": {
    label: "Seedance Pro",
    endpoints: {
      t2v: "fal-ai/bytedance/seedance/v1/pro/text-to-video",
      i2v: "fal-ai/bytedance/seedance/v1/pro/image-to-video",
    },
    durations: [5, 10], aspects: ["16:9", "9:16", "1:1"], resolutions: ["480p", "1080p"], usdPerSec: 0.12,
  },
  "seedance-lite": {
    label: "Seedance Lite",
    endpoints: {
      t2v: "fal-ai/bytedance/seedance/v1/lite/text-to-video",
      i2v: "fal-ai/bytedance/seedance/v1/lite/image-to-video",
    },
    durations: [5, 10], aspects: ["16:9", "9:16", "1:1"], resolutions: ["480p", "720p"], usdPerSec: 0.036,
  },
  "kling": {
    label: "Kling",
    endpoints: {
      t2v: "fal-ai/kling-video/v2.1/master/text-to-video",
      i2v: "fal-ai/kling-video/v2.1/standard/image-to-video",
    },
    durations: [5, 10], aspects: ["16:9", "9:16", "1:1"], resolutions: ["1080p"], usdPerSec: 0.056,
  },
  "hailuo": {
    label: "MiniMax Hailuo",
    endpoints: {
      t2v: "fal-ai/minimax/hailuo-02/standard/text-to-video",
      i2v: "fal-ai/minimax/hailuo-02/standard/image-to-video",
    },
    durations: [6, 10], aspects: ["16:9"], resolutions: ["768p"], usdPerSec: 0.045,
  },
  "veo": {
    label: "Google Veo",
    endpoints: { t2v: "fal-ai/veo3/fast", i2v: "fal-ai/veo3/fast/image-to-video" },
    durations: [8], aspects: ["16:9", "9:16"], resolutions: ["720p", "1080p"], usdPerSec: 0.25,
  },
};

const buckets = new Map<string, { day: string; count: number }>();
const minute = new Map<string, { start: number; count: number }>();

function json(origin: string, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Max-Age": "600",
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function hash(id: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("video-studio:v1:" + id));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function underMinuteLimit(key: string): boolean {
  const now = Date.now();
  const b = minute.get(key);
  if (!b || now - b.start >= 60000) {
    if (minute.size > 5000) for (const [k, v] of minute) if (now - v.start >= 60000) minute.delete(k);
    minute.set(key, { start: now, count: 1 });
    return true;
  }
  b.count += 1;
  return b.count <= 40;
}

// 인스턴스 메모리 기준 하루 한도. 여러 인스턴스에서 정확히 세려면 DB 테이블로 옮길 것.
function takeDaily(key: string, limit: number): number {
  const day = new Date().toISOString().slice(0, 10);
  const b = buckets.get(key);
  if (!b || b.day !== day) {
    if (buckets.size > 20000) buckets.clear();
    buckets.set(key, { day, count: 1 });
    return limit - 1;
  }
  if (b.count >= limit) return -1;
  b.count += 1;
  return limit - b.count;
}

function falHeaders(key: string): HeadersInit {
  return { "Authorization": "Key " + key, "Content-Type": "application/json" };
}

// fal 요청 URL만 허용 (SSRF 방지)
function isFalQueueUrl(u: unknown): u is string {
  if (typeof u !== "string" || u.length > 500) return false;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && url.hostname === "queue.fal.run" && url.pathname.includes("/requests/");
  } catch {
    return false;
  }
}

function buildInput(spec: ModelSpec, mode: Mode, b: Record<string, unknown>): Record<string, unknown> {
  const input: Record<string, unknown> = {
    prompt: b.prompt,
    duration: String(b.duration),
    aspect_ratio: b.aspect,
  };
  if (spec.resolutions.length > 1) input.resolution = b.resolution;
  if (mode === "i2v") input.image_url = b.image;
  if (typeof b.negative === "string" && b.negative.trim()) input.negative_prompt = b.negative.slice(0, 1000);
  if (Number.isSafeInteger(b.seed) && (b.seed as number) >= 0) input.seed = b.seed;
  // Veo는 "8s" 형식을 받는다
  if (spec.label === "Google Veo") input.duration = String(b.duration) + "s";
  return input;
}

function validate(b: Record<string, unknown>): string | null {
  const spec = MODELS[b.model as string];
  if (!spec) return "unknown_model";
  const mode = b.mode as Mode;
  if (!spec.endpoints[mode]) return "mode_not_supported";
  if (typeof b.prompt !== "string" || !b.prompt.trim() || b.prompt.length > MAX_PROMPT) return "invalid_prompt";
  if (!spec.durations.includes(Number(b.duration))) return "invalid_duration";
  if (!spec.aspects.includes(b.aspect as string)) return "invalid_aspect";
  if (!spec.resolutions.includes(b.resolution as string)) return "invalid_resolution";
  if (mode === "i2v") {
    const img = b.image;
    if (typeof img !== "string") return "image_required";
    const isData = /^data:image\/(png|jpe?g|webp);base64,/.test(img);
    const isHttps = /^https:\/\//.test(img) && img.length < 2000;
    if (!isData && !isHttps) return "invalid_image";
    if (isData && img.length * 0.75 > MAX_IMAGE_BYTES) return "image_too_large";
  }
  return null;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });

  if (req.method === "GET") {
    // 모델 목록: 클라이언트가 서버 기준 옵션을 받아 화면을 맞춘다
    const models = Object.entries(MODELS).map(([id, m]) => ({
      id, label: m.label, modes: Object.keys(m.endpoints), durations: m.durations,
      aspects: m.aspects, resolutions: m.resolutions, usdPerSec: m.usdPerSec,
    }));
    return json(origin, { models, configured: Boolean(Deno.env.get("FAL_KEY")) });
  }
  if (req.method !== "POST") return json(origin, { error: "method_not_allowed" }, 405);

  const key = Deno.env.get("FAL_KEY");
  if (!key) return json(origin, { error: "not_configured" }, 503);

  let b: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_IMAGE_BYTES * 1.4 + 20000) return json(origin, { error: "payload_too_large" }, 413);
    b = JSON.parse(text);
  } catch {
    return json(origin, { error: "invalid_request" }, 400);
  }
  if (!b || typeof b !== "object" || !UUID.test(String(b.visitorId ?? ""))) {
    return json(origin, { error: "invalid_request" }, 400);
  }
  const visitor = await hash(String(b.visitorId));
  if (!underMinuteLimit(visitor)) return json(origin, { error: "rate_limited" }, 429);

  try {
    if (b.action === "submit") {
      const err = validate(b);
      if (err) return json(origin, { error: err }, 400);
      const limit = Math.max(1, Number(Deno.env.get("STUDIO_DAILY_LIMIT") ?? "10") || 10);
      const remaining = takeDaily(visitor, limit);
      if (remaining < 0) return json(origin, { error: "daily_limit", limit }, 429);

      const spec = MODELS[b.model as string];
      const mode = b.mode as Mode;
      const endpoint = spec.endpoints[mode]!;
      const res = await fetch(FAL_QUEUE + endpoint, {
        method: "POST",
        headers: falHeaders(key),
        body: JSON.stringify(buildInput(spec, mode, b)),
        signal: AbortSignal.timeout(30000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.request_id) {
        console.error("fal submit failed", res.status, JSON.stringify(data).slice(0, 500));
        return json(origin, { error: "provider_error", status: res.status }, 502);
      }
      return json(origin, {
        jobId: data.request_id,
        statusUrl: data.status_url,
        responseUrl: data.response_url,
        remaining,
      });
    }

    if (b.action === "status") {
      if (!isFalQueueUrl(b.statusUrl) || !isFalQueueUrl(b.responseUrl)) {
        return json(origin, { error: "invalid_request" }, 400);
      }
      const s = await fetch(b.statusUrl + (b.statusUrl.includes("?") ? "&" : "?") + "logs=0", {
        headers: falHeaders(key),
        signal: AbortSignal.timeout(15000),
      });
      const st = await s.json().catch(() => ({}));
      if (!s.ok) return json(origin, { status: "FAILED", error: "provider_error" }, 200);
      if (st.status !== "COMPLETED") {
        return json(origin, { status: st.status ?? "IN_QUEUE", position: st.queue_position ?? null });
      }
      const r = await fetch(b.responseUrl, { headers: falHeaders(key), signal: AbortSignal.timeout(15000) });
      const out = await r.json().catch(() => ({}));
      const url = out?.video?.url ?? out?.videos?.[0]?.url ?? null;
      if (!r.ok || !url) return json(origin, { status: "FAILED", error: out?.detail ? "generation_failed" : "no_video" });
      return json(origin, { status: "COMPLETED", videoUrl: url, seed: out.seed ?? null });
    }

    return json(origin, { error: "invalid_request" }, 400);
  } catch (e) {
    console.error("video-studio error", e instanceof Error ? e.message : e);
    return json(origin, { error: "unavailable" }, 503);
  }
});
