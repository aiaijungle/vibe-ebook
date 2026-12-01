// 바이브 스튜디오 생성 함수 — 이미지·영상·오디오·도구를 fal.ai 큐로 보낸다.
// 크레딧은 제출 전에 차감하고, 제출 실패·생성 실패 시 한 번만 환불한다.
//
// 시크릿: FAL_KEY (필수). SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY 는 플랫폼이 넣어 준다.
// 배포:   supabase functions deploy studio
// 주의:   fal 모델 ID는 자주 바뀐다. 배포 전에 https://fal.ai/models 에서 CATALOG의 endpoint를 확인할 것.

const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "http://localhost:8000", "http://127.0.0.1:8000"]);
const FAL_QUEUE = "https://queue.fal.run/";
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;

type Kind = "image" | "video" | "audio" | "tool";
type FieldType = "text" | "image" | "video" | "select" | "number";
interface Field {
  key: string; type: FieldType; label: string; required?: boolean;
  max?: number; min?: number; options?: (string | number)[]; default?: string | number;
}
interface Model {
  id: string; kind: Kind; label: string; desc: string;
  endpoint: string; endpointWithImage?: string;
  credits: number; perSecond?: boolean;       // perSecond면 credits × duration
  fields: Field[];
  build: (v: Record<string, unknown>) => Record<string, unknown>;
}

const ASPECTS_IMG = ["1:1", "16:9", "9:16", "4:3", "3:4"];
const FLUX_SIZE: Record<string, string> = {
  "1:1": "square_hd", "16:9": "landscape_16_9", "9:16": "portrait_16_9", "4:3": "landscape_4_3", "3:4": "portrait_4_3",
};
const prompt = (max = 20000, label = "프롬프트"): Field => ({ key: "prompt", type: "text", label, required: true, max });
const optImage: Field = { key: "image", type: "image", label: "시작 이미지 (선택)" };
const needImage: Field = { key: "image", type: "image", label: "이미지", required: true };
const opt = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));

function videoModel(id: string, label: string, desc: string, base: string, t2v: string, i2v: string,
  credits: number, durations: number[], aspects: string[], resolutions: string[], durFmt = (d: number) => String(d)): Model {
  const fields: Field[] = [prompt(), optImage,
    { key: "aspect", type: "select", label: "화면비", options: aspects, default: aspects[0] },
    { key: "duration", type: "select", label: "길이(초)", options: durations, default: durations[0] }];
  if (resolutions.length > 1) fields.push({ key: "resolution", type: "select", label: "해상도", options: resolutions, default: resolutions[resolutions.length - 1] });
  fields.push({ key: "negative", type: "text", label: "네거티브 프롬프트", max: 1000 });
  return {
    id, kind: "video", label, desc, endpoint: base + t2v, endpointWithImage: base + i2v, credits, perSecond: true, fields,
    build: (v) => opt({
      prompt: v.prompt, image_url: v.image, aspect_ratio: v.image ? undefined : v.aspect,
      duration: durFmt(Number(v.duration)), resolution: resolutions.length > 1 ? v.resolution : undefined,
      negative_prompt: v.negative,
    }),
  };
}

const CATALOG: Model[] = [
  // ── 이미지
  { id: "flux-schnell", kind: "image", label: "Flux Schnell", desc: "빠르고 저렴한 초안", endpoint: "fal-ai/flux/schnell", credits: 2,
    fields: [prompt(), { key: "aspect", type: "select", label: "화면비", options: ASPECTS_IMG, default: "1:1" }],
    build: (v) => ({ prompt: v.prompt, image_size: FLUX_SIZE[v.aspect as string], num_images: 1 }) },
  { id: "flux-dev", kind: "image", label: "Flux Dev", desc: "디테일이 좋은 범용 모델", endpoint: "fal-ai/flux/dev", credits: 5,
    fields: [prompt(), { key: "aspect", type: "select", label: "화면비", options: ASPECTS_IMG, default: "1:1" }],
    build: (v) => ({ prompt: v.prompt, image_size: FLUX_SIZE[v.aspect as string], num_images: 1 }) },
  { id: "seedream", kind: "image", label: "Seedream", desc: "한글 텍스트·포스터에 강함", endpoint: "fal-ai/bytedance/seedream/v3/text-to-image", credits: 6,
    fields: [prompt(), { key: "aspect", type: "select", label: "화면비", options: ASPECTS_IMG, default: "1:1" }],
    build: (v) => ({ prompt: v.prompt, aspect_ratio: v.aspect, num_images: 1 }) },
  { id: "image-edit", kind: "image", label: "이미지 편집", desc: "올린 이미지를 문장으로 고치기", endpoint: "fal-ai/flux-pro/kontext", credits: 8,
    fields: [needImage, prompt(4000, "무엇을 바꿀까요?")],
    build: (v) => ({ prompt: v.prompt, image_url: v.image }) },
  { id: "character-sheet", kind: "image", label: "캐릭터 시트", desc: "같은 인물의 앞·옆·뒤 모습 한 장", endpoint: "fal-ai/flux/dev", credits: 5,
    fields: [prompt(4000, "캐릭터 설명")],
    build: (v) => ({
      prompt: "character reference sheet, same character shown in front view, three-quarter view, side view and back view, " +
        "full body, neutral pose, plain light gray background, consistent outfit and face, clean studio lighting. Character: " + v.prompt,
      image_size: "landscape_16_9", num_images: 1,
    }) },

  // ── 영상
  videoModel("seedance-lite", "Seedance Lite", "가성비 좋은 기본 영상", "fal-ai/bytedance/seedance/v1/lite/", "text-to-video", "image-to-video",
    4, [5, 10], ["16:9", "9:16", "1:1"], ["480p", "720p"]),
  videoModel("seedance-pro", "Seedance Pro", "고품질·1080p", "fal-ai/bytedance/seedance/v1/pro/", "text-to-video", "image-to-video",
    12, [5, 10], ["16:9", "9:16", "1:1"], ["480p", "1080p"]),
  videoModel("kling", "Kling", "역동적인 움직임", "fal-ai/kling-video/v2.1/", "master/text-to-video", "standard/image-to-video",
    8, [5, 10], ["16:9", "9:16", "1:1"], ["1080p"]),
  videoModel("hailuo", "MiniMax Hailuo", "자연스러운 물리 표현", "fal-ai/minimax/hailuo-02/standard/", "text-to-video", "image-to-video",
    6, [6, 10], ["16:9"], ["768p"]),
  videoModel("veo", "Google Veo", "소리까지 함께 생성", "fal-ai/veo3/fast", "", "/image-to-video",
    30, [8], ["16:9", "9:16"], ["720p", "1080p"], (d) => d + "s"),

  // ── 오디오
  { id: "tts", kind: "audio", label: "음성 (TTS)", desc: "대본을 자연스러운 목소리로", endpoint: "fal-ai/minimax/speech-02-hd", credits: 3,
    fields: [{ key: "text", type: "text", label: "읽을 대본", required: true, max: 5000 },
      { key: "voice", type: "select", label: "목소리", options: ["Wise_Woman", "Friendly_Person", "Deep_Voice_Man", "Calm_Woman", "Casual_Guy", "Lively_Girl"], default: "Calm_Woman" },
      { key: "speed", type: "select", label: "속도", options: [0.8, 1, 1.2], default: 1 }],
    build: (v) => ({ text: v.text, voice_setting: { voice_id: v.voice, speed: Number(v.speed) }, output_format: "url" }) },
  { id: "music", kind: "audio", label: "배경음악", desc: "분위기만 쓰면 BGM 생성", endpoint: "fal-ai/stable-audio", credits: 6,
    fields: [prompt(2000, "음악 분위기"), { key: "seconds", type: "select", label: "길이(초)", options: [10, 30, 47], default: 30 }],
    build: (v) => ({ prompt: v.prompt, seconds_total: Number(v.seconds) }) },

  // ── 빠른 도구
  { id: "remove-bg", kind: "tool", label: "배경 제거", desc: "피사체만 남기고 투명 배경", endpoint: "fal-ai/birefnet", credits: 1,
    fields: [needImage], build: (v) => ({ image_url: v.image }) },
  { id: "upscale", kind: "tool", label: "고화질 변환", desc: "해상도 2배·4배", endpoint: "fal-ai/esrgan", credits: 2,
    fields: [needImage, { key: "scale", type: "select", label: "배율", options: [2, 4], default: 2 }],
    build: (v) => ({ image_url: v.image, scale: Number(v.scale) }) },
  { id: "interpolate", kind: "tool", label: "프레임 보간", desc: "끊기는 영상을 부드럽게", endpoint: "fal-ai/rife/video", credits: 4,
    fields: [{ key: "video", type: "video", label: "영상", required: true }],
    build: (v) => ({ video_url: v.video }) },
];
const BY_ID = new Map(CATALOG.map((m) => [m.id, m]));

// ── 공통
function json(origin: string, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Max-Age": "600", "Cache-Control": "no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff",
    },
  });
}
const env = (k: string) => Deno.env.get(k) ?? "";

async function db(path: string, init: { method?: string; body?: unknown; prefer?: string } = {}) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const res = await fetch(env("SUPABASE_URL") + path, {
    method: init.method ?? "GET",
    headers: {
      apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json",
      ...(init.prefer ? { Prefer: init.prefer } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error("db " + res.status + " " + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}
const rpc = (fn: string, args: Record<string, unknown>) => db("/rest/v1/rpc/" + fn, { method: "POST", body: args });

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

const minute = new Map<string, { start: number; count: number }>();
function underLimit(key: string): boolean {
  const now = Date.now(), b = minute.get(key);
  if (!b || now - b.start >= 60000) {
    if (minute.size > 5000) for (const [k, v] of minute) if (now - v.start >= 60000) minute.delete(k);
    minute.set(key, { start: now, count: 1 });
    return true;
  }
  return ++b.count <= 60;
}

function isMedia(v: unknown, type: "image" | "video"): boolean {
  if (typeof v !== "string") return false;
  if (/^https:\/\//.test(v)) return v.length < 2000;
  const re = type === "image" ? /^data:image\/(png|jpe?g|webp);base64,/ : /^data:video\/(mp4|webm|quicktime);base64,/;
  return re.test(v) && v.length * 0.75 <= MAX_MEDIA_BYTES;
}

// 반환: [정리된 값, 오류코드]
function validate(m: Model, raw: Record<string, unknown>): [Record<string, unknown>, string | null] {
  const out: Record<string, unknown> = {};
  for (const f of m.fields) {
    let v = raw[f.key];
    if (v === undefined || v === null || v === "") {
      if (f.required) return [out, "missing_" + f.key];
      if (f.default !== undefined) out[f.key] = f.default;
      continue;
    }
    if (f.type === "text") {
      if (typeof v !== "string" || !v.trim() || v.length > (f.max ?? 20000)) return [out, "invalid_" + f.key];
      v = v.trim();
    } else if (f.type === "image" || f.type === "video") {
      if (!isMedia(v, f.type)) return [out, "invalid_" + f.key];
    } else if (f.type === "select") {
      const hit = f.options!.find((o) => String(o) === String(v));
      if (hit === undefined) return [out, "invalid_" + f.key];
      v = hit;
    }
    out[f.key] = v;
  }
  return [out, null];
}

function costOf(m: Model, v: Record<string, unknown>): number {
  return m.perSecond ? m.credits * Number(v.duration) : m.credits;
}

function pickOutput(o: Record<string, any>): { url: string; type: string } | null {
  const cands: [unknown, string][] = [
    [o?.video?.url, "video"], [o?.videos?.[0]?.url, "video"],
    [o?.images?.[0]?.url, "image"], [o?.image?.url, "image"],
    [o?.audio?.url, "audio"], [o?.audio_file?.url, "audio"], [o?.audio_url, "audio"],
  ];
  for (const [u, t] of cands) if (typeof u === "string" && u.startsWith("https://")) return { url: u, type: t };
  return null;
}

function isFalUrl(u: unknown): u is string {
  try { const x = new URL(String(u)); return x.protocol === "https:" && x.hostname === "queue.fal.run"; } catch { return false; }
}

async function refresh(job: Record<string, any>, falKey: string) {
  if (!isFalUrl(job.provider_status_url) || !isFalUrl(job.provider_response_url)) return job;
  const h = { Authorization: "Key " + falKey };
  const s = await fetch(job.provider_status_url, { headers: h, signal: AbortSignal.timeout(12000) });
  const st = await s.json().catch(() => ({}));
  let patch: Record<string, unknown> | null = null;
  if (st.status === "COMPLETED") {
    const r = await fetch(job.provider_response_url, { headers: h, signal: AbortSignal.timeout(12000) });
    const out = await r.json().catch(() => ({}));
    const media = r.ok ? pickOutput(out) : null;
    patch = media ? { status: "COMPLETED", output: media } : { status: "FAILED", error: "generation_failed" };
  } else if (s.status >= 400 && s.status !== 429) {
    patch = { status: "FAILED", error: "provider_error" };
  } else if (st.status && st.status !== job.status) {
    patch = { status: st.status };
  }
  if (!patch) return job;
  patch.updated_at = new Date().toISOString();
  const [row] = await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "PATCH", body: patch, prefer: "return=representation" });
  if (patch.status === "FAILED") await rpc("studio_refund_job", { p_job: job.id });
  return row ?? { ...job, ...patch };
}

const PUBLIC_JOB = "id,kind,model,input,status,cost,refunded,output,error,deleted_at,created_at,updated_at";
const publicJob = (j: Record<string, any>) => Object.fromEntries(PUBLIC_JOB.split(",").map((k) => [k, j[k]]));

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });

  if (req.method === "GET") {
    return json(origin, {
      configured: Boolean(env("FAL_KEY")),
      models: CATALOG.map(({ id, kind, label, desc, credits, perSecond, fields, endpointWithImage }) =>
        ({ id, kind, label, desc, credits, perSecond: !!perSecond, fields, acceptsImage: !!endpointWithImage })),
    });
  }
  if (req.method !== "POST") return json(origin, { error: "method_not_allowed" }, 405);

  const falKey = env("FAL_KEY");
  if (!falKey) return json(origin, { error: "not_configured" }, 503);
  const user = await currentUser(req);
  if (!user) return json(origin, { error: "login_required" }, 401);
  if (!underLimit(user)) return json(origin, { error: "rate_limited" }, 429);

  let b: Record<string, any>;
  try {
    const text = await req.text();
    if (text.length > MAX_MEDIA_BYTES * 1.4 + 50000) return json(origin, { error: "payload_too_large" }, 413);
    b = JSON.parse(text);
    if (!b || typeof b !== "object") throw new Error();
  } catch {
    return json(origin, { error: "invalid_request" }, 400);
  }

  try {
    if (b.action === "generate") {
      const m = BY_ID.get(String(b.model));
      if (!m) return json(origin, { error: "unknown_model" }, 400);
      const [v, err] = validate(m, b.params ?? {});
      if (err) return json(origin, { error: err }, 400);
      const cost = costOf(m, v);

      // 이미지·영상 원본은 DB에 넣지 않는다
      const stored: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) stored[k] = typeof val === "string" && val.startsWith("data:") ? "(업로드)" : val;
      const [job] = await db("/rest/v1/studio_jobs", {
        method: "POST", prefer: "return=representation",
        body: { user_id: user, kind: m.kind, model: m.id, input: stored, cost, status: "IN_QUEUE" },
      });
      const balance = await rpc("studio_spend", { p_user: user, p_amount: cost, p_ref: job.id });
      if (balance < 0) {
        await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "DELETE" });
        return json(origin, { error: "insufficient_credits", cost }, 402);
      }

      const endpoint = v.image && m.endpointWithImage ? m.endpointWithImage : m.endpoint;
      const res = await fetch(FAL_QUEUE + endpoint, {
        method: "POST", headers: { Authorization: "Key " + falKey, "Content-Type": "application/json" },
        body: JSON.stringify(m.build(v)), signal: AbortSignal.timeout(30000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.request_id) {
        console.error("fal submit failed", m.id, res.status, JSON.stringify(data).slice(0, 300));
        await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "PATCH", body: { status: "FAILED", error: "provider_error" } });
        const refunded = await rpc("studio_refund_job", { p_job: job.id });
        return json(origin, { error: "provider_error", balance: refunded }, 502);
      }
      const [row] = await db("/rest/v1/studio_jobs?id=eq." + job.id, {
        method: "PATCH", prefer: "return=representation",
        body: { provider_status_url: data.status_url, provider_response_url: data.response_url },
      });
      return json(origin, { job: publicJob(row), balance });
    }

    if (b.action === "status") {
      const ids = Array.isArray(b.ids) ? b.ids.filter((x: unknown) => typeof x === "string" && /^[0-9a-f-]{36}$/.test(x)).slice(0, 20) : [];
      if (!ids.length) return json(origin, { jobs: [] });
      const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user + "&id=in.(" + ids.join(",") + ")&select=*");
      const jobs = [];
      for (const j of rows) jobs.push(publicJob(j.status === "IN_QUEUE" || j.status === "IN_PROGRESS" ? await refresh(j, falKey) : j));
      return json(origin, { jobs });
    }

    if (b.action === "delete" || b.action === "restore") {
      if (typeof b.id !== "string" || !/^[0-9a-f-]{36}$/.test(b.id)) return json(origin, { error: "invalid_request" }, 400);
      const rows = await db("/rest/v1/studio_jobs?id=eq." + b.id + "&user_id=eq." + user, {
        method: "PATCH", prefer: "return=representation",
        body: { deleted_at: b.action === "delete" ? new Date().toISOString() : null },
      });
      if (!rows.length) return json(origin, { error: "not_found" }, 404);
      return json(origin, { job: publicJob(rows[0]) });
    }

    return json(origin, { error: "invalid_request" }, 400);
  } catch (e) {
    console.error("studio error", e instanceof Error ? e.message : e);
    return json(origin, { error: "unavailable" }, 503);
  }
});
