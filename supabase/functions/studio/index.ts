// 바이브 스튜디오 생성 함수 — 이미지·영상·오디오·도구를 fal.ai 큐로 보낸다.
// 크레딧은 제출 전에 차감하고, 제출 실패·생성 실패 시 한 번만 환불한다.
//
// 시크릿: FAL_KEY (필수), STUDIO_WEBHOOK_SECRET (선택). SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY 는 플랫폼이 넣어 준다.
// 배포:   supabase functions deploy studio --no-verify-jwt   (인증은 함수 안에서: 사용자 JWT, API 키, 웹훅 토큰)
// 경로:   GET 카탈로그 · POST 생성/상태/삭제/API키/관리자 · ?webhook=fal (fal 완료 알림) · ?mcp (MCP 서버)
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
const env = (k: string) => Deno.env.get(k) ?? "";
const CORS_HEADERS = "authorization, apikey, content-type, x-client-info, mcp-session-id, mcp-protocol-version";

function json(origin: string, data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": CORS_HEADERS,
      "Access-Control-Max-Age": "600", "Cache-Control": "no-store", "Vary": "Origin", "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });
}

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

async function sha256(s: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface User { id: string; email: string }
async function userFromJwt(req: Request): Promise<User | null> {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || auth.startsWith("Bearer vs_")) return null;
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env("SUPABASE_ANON_KEY") }, signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const u = await res.json().catch(() => null);
  return typeof u?.id === "string" ? { id: u.id, email: String(u.email ?? "") } : null;
}
async function userFromApiKey(req: Request): Promise<User | null> {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer (vs_[0-9a-f]{40})$/);
  if (!m) return null;
  const rows = await db("/rest/v1/studio_api_keys?key_hash=eq." + await sha256(m[1]) + "&revoked_at=is.null&select=id,user_id");
  if (!rows?.length) return null;
  db("/rest/v1/studio_api_keys?id=eq." + rows[0].id, { method: "PATCH", body: { last_used_at: new Date().toISOString() } }).catch(() => {});
  return { id: rows[0].user_id, email: "" };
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

const costOf = (m: Model, v: Record<string, unknown>) => m.perSecond ? m.credits * Number(v.duration) : m.credits;

// deno-lint-ignore no-explicit-any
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

async function webhookSecret(): Promise<string> {
  return env("STUDIO_WEBHOOK_SECRET") || (await sha256("fal-webhook:" + env("SUPABASE_SERVICE_ROLE_KEY"))).slice(0, 40);
}

// ── 결과물 영구 보관 (Supabase Storage). 실패하면 fal 주소를 그대로 쓴다
const EXT: Record<string, string> = {
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/mp4": "m4a",
};
const STORE_LIMIT = 50 * 1024 * 1024;
async function persist(userId: string, jobId: string, media: { url: string; type: string }) {
  try {
    const src = await fetch(media.url, { signal: AbortSignal.timeout(60000) });
    if (!src.ok) return media;
    const len = Number(src.headers.get("content-length") ?? "0");
    if (len > STORE_LIMIT) return media;
    const ctype = (src.headers.get("content-type") ?? "").split(";")[0].trim();
    const ext = EXT[ctype] ?? (media.type === "video" ? "mp4" : media.type === "audio" ? "mp3" : "png");
    const body = await src.arrayBuffer();
    if (body.byteLength > STORE_LIMIT) return media;
    const path = `${userId}/${jobId}.${ext}`;
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    const up = await fetch(env("SUPABASE_URL") + "/storage/v1/object/studio-outputs/" + path, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, apikey: key, "Content-Type": ctype || "application/octet-stream", "x-upsert": "true" },
      body, signal: AbortSignal.timeout(60000),
    });
    if (!up.ok) { console.error("storage upload failed", up.status); return media; }
    return { url: env("SUPABASE_URL") + "/storage/v1/object/public/studio-outputs/" + path, type: media.type, source: media.url };
  } catch (e) {
    console.error("persist failed", e instanceof Error ? e.message : e);
    return media;
  }
}

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
async function refresh(job: Row): Promise<Row> {
  if (!isFalUrl(job.provider_status_url) || !isFalUrl(job.provider_response_url)) return job;
  const h = { Authorization: "Key " + env("FAL_KEY") };
  const s = await fetch(job.provider_status_url, { headers: h, signal: AbortSignal.timeout(12000) });
  const st = await s.json().catch(() => ({}));
  let patch: Row | null = null;
  if (st.status === "COMPLETED") {
    const r = await fetch(job.provider_response_url, { headers: h, signal: AbortSignal.timeout(12000) });
    const out = await r.json().catch(() => ({}));
    const media = r.ok ? pickOutput(out) : null;
    patch = media
      ? { status: "COMPLETED", output: await persist(job.user_id, job.id, media), provider_output_url: media.url }
      : { status: "FAILED", error: "generation_failed" };
  } else if (s.status >= 400 && s.status !== 429) {
    patch = { status: "FAILED", error: "provider_error" };
  } else if (st.status && st.status !== job.status) {
    patch = { status: st.status };
  }
  if (!patch) return job;
  patch.updated_at = new Date().toISOString();
  // 이미 끝난 작업은 다시 바꾸지 않는다 (웹훅과 폴링이 겹쳐도 안전)
  const rows = await db("/rest/v1/studio_jobs?id=eq." + job.id + "&status=in.(IN_QUEUE,IN_PROGRESS)", {
    method: "PATCH", body: patch, prefer: "return=representation",
  });
  if (!rows?.length) return (await db("/rest/v1/studio_jobs?id=eq." + job.id + "&select=*"))[0] ?? job;
  if (patch.status === "FAILED") await rpc("studio_refund_job", { p_job: job.id });
  return rows[0];
}

const PUBLIC_JOB = "id,kind,model,input,status,cost,refunded,output,error,deleted_at,created_at,updated_at";
const publicJob = (j: Row) => Object.fromEntries(PUBLIC_JOB.split(",").map((k) => [k, j[k]]));

// ── 생성 (브라우저·MCP 공용)
async function createJob(user: string, modelId: string, params: Row): Promise<{ status: number; body: Row }> {
  const m = BY_ID.get(modelId);
  if (!m) return { status: 400, body: { error: "unknown_model" } };
  const [v, err] = validate(m, params ?? {});
  if (err) return { status: 400, body: { error: err } };
  const cost = costOf(m, v);

  const stored: Row = {};
  for (const [k, val] of Object.entries(v)) stored[k] = typeof val === "string" && val.startsWith("data:") ? "(업로드)" : val;
  const [job] = await db("/rest/v1/studio_jobs", {
    method: "POST", prefer: "return=representation",
    body: { user_id: user, kind: m.kind, model: m.id, input: stored, cost, status: "IN_QUEUE" },
  });
  const balance = await rpc("studio_spend", { p_user: user, p_amount: cost, p_ref: job.id });
  if (balance < 0) {
    await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "DELETE" });
    return { status: 402, body: { error: "insufficient_credits", cost } };
  }

  const endpoint = v.image && m.endpointWithImage ? m.endpointWithImage : m.endpoint;
  const hook = env("SUPABASE_URL") + "/functions/v1/studio?webhook=fal&token=" + await webhookSecret();
  let data: Row = {}, ok = false, status = 0;
  try {
    const res = await fetch(FAL_QUEUE + endpoint + "?fal_webhook=" + encodeURIComponent(hook), {
      method: "POST", headers: { Authorization: "Key " + env("FAL_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify(m.build(v)), signal: AbortSignal.timeout(30000),
    });
    status = res.status;
    data = await res.json().catch(() => ({}));
    ok = res.ok && !!data.request_id;
  } catch (e) {
    console.error("fal submit error", e instanceof Error ? e.message : e);
  }
  if (!ok) {
    console.error("fal submit failed", m.id, status, JSON.stringify(data).slice(0, 300));
    await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "PATCH", body: { status: "FAILED", error: "provider_error" } });
    const refunded = await rpc("studio_refund_job", { p_job: job.id });
    return { status: 502, body: { error: "provider_error", balance: refunded } };
  }
  const [row] = await db("/rest/v1/studio_jobs?id=eq." + job.id, {
    method: "PATCH", prefer: "return=representation",
    body: { provider_status_url: data.status_url, provider_response_url: data.response_url, provider_request_id: data.request_id },
  });
  return { status: 200, body: { job: publicJob(row), balance } };
}

async function jobsStatus(user: string, ids: string[]): Promise<Row[]> {
  ids = ids.filter((x) => UUID_RE.test(x)).slice(0, 20);
  if (!ids.length) return [];
  const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user + "&id=in.(" + ids.join(",") + ")&select=*");
  const out = [];
  for (const j of rows) out.push(publicJob(j.status === "IN_QUEUE" || j.status === "IN_PROGRESS" ? await refresh(j) : j));
  return out;
}

function catalogPublic() {
  return CATALOG.map(({ id, kind, label, desc, credits, perSecond, fields, endpointWithImage }) =>
    ({ id, kind, label, desc, credits, perSecond: !!perSecond, fields, acceptsImage: !!endpointWithImage }));
}

// ── fal 웹훅: 본문은 믿지 않고 request_id로 fal에 다시 물어본다
async function handleFalWebhook(req: Request, url: URL): Promise<Response> {
  const token = url.searchParams.get("token") ?? "";
  const secret = await webhookSecret();
  if (token.length !== secret.length || (await sha256(token)) !== (await sha256(secret))) return json("null", { error: "forbidden" }, 403);
  const body = await req.json().catch(() => ({}));
  const rid = String(body?.request_id ?? body?.gateway_request_id ?? "");
  if (!/^[A-Za-z0-9-]{8,80}$/.test(rid)) return json("null", { error: "invalid_request" }, 400);
  const rows = await db("/rest/v1/studio_jobs?provider_request_id=eq." + rid + "&select=*");
  if (rows?.[0] && (rows[0].status === "IN_QUEUE" || rows[0].status === "IN_PROGRESS")) await refresh(rows[0]);
  return json("null", { ok: true });
}

// ── MCP (Streamable HTTP, JSON 응답). 인증: Authorization: Bearer vs_...
const MCP_TOOLS = [
  { name: "list_models", description: "List available image, video, audio and tool models with credit prices and input fields.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["image", "video", "audio", "tool"] } } } },
  { name: "get_credits", description: "Get the current credit balance.", inputSchema: { type: "object", properties: {} } },
  { name: "generate", description: "Start a generation job. Credits are charged up front and refunded automatically if it fails. Poll with get_job.",
    inputSchema: { type: "object", required: ["model", "params"], properties: {
      model: { type: "string", description: "Model id from list_models, e.g. seedance-lite, flux-dev, tts" },
      params: { type: "object", description: "Field values keyed by field key from list_models (prompt, image (https URL), aspect, duration, ...)" } } } },
  { name: "get_job", description: "Get a job's status and, when completed, the output URL.",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
  { name: "list_jobs", description: "List recent jobs.", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } } } },
];
async function mcpCall(user: string, name: string, a: Row): Promise<Row> {
  if (name === "list_models") return catalogPublic().filter((m) => !a.kind || m.kind === a.kind);
  if (name === "get_credits") return { credits: (await db("/rest/v1/studio_profiles?user_id=eq." + user + "&select=credits"))[0]?.credits ?? 0 };
  if (name === "generate") {
    if (!underLimit(user)) throw new Error("rate_limited");
    const r = await createJob(user, String(a.model ?? ""), (a.params ?? {}) as Row);
    if (r.status !== 200) throw new Error(String(r.body.error));
    return r.body;
  }
  if (name === "get_job") {
    const [j] = await jobsStatus(user, [String(a.id ?? "")]);
    if (!j) throw new Error("not_found");
    return j;
  }
  if (name === "list_jobs") {
    const n = Math.min(50, Math.max(1, Number(a.limit) || 10));
    return (await db("/rest/v1/studio_jobs?user_id=eq." + user + "&deleted_at=is.null&order=created_at.desc&limit=" + n + "&select=" + PUBLIC_JOB));
  }
  throw new Error("unknown_tool");
}
async function handleMcp(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  const o = origin && SITE_ORIGINS.has(origin) ? origin : "*";
  if (req.method === "OPTIONS") return json(o, { ok: true });
  if (req.method !== "POST") return json(o, { error: "method_not_allowed" }, 405, { Allow: "POST" });
  const user = await userFromApiKey(req);
  // deno-lint-ignore no-explicit-any
  let msg: any;
  try { msg = JSON.parse(await req.text()); } catch {
    return json(o, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(msg)) return json(o, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch not supported" } }, 400);
  const id = msg?.id ?? null;
  const reply = (result: unknown) => json(o, { jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string, status = 200) => json(o, { jsonrpc: "2.0", id, error: { code, message } }, status);
  if (msg?.method === "initialize") {
    return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "vibe-studio", version: "1.0.0" },
      instructions: "Generate images, video, voice and music with Vibe Studio credits. Call list_models first, then generate, then poll get_job until COMPLETED." });
  }
  if (typeof msg?.method === "string" && msg.method.startsWith("notifications/")) return new Response(null, { status: 202, headers: { "Access-Control-Allow-Origin": o } });
  if (msg?.method === "ping") return reply({});
  if (!user) return fail(-32001, "Unauthorized: send Authorization: Bearer <Vibe Studio API key>", 401);
  if (msg?.method === "tools/list") return reply({ tools: MCP_TOOLS });
  if (msg?.method === "tools/call") {
    try {
      const out = await mcpCall(user.id, String(msg.params?.name ?? ""), (msg.params?.arguments ?? {}) as Row);
      return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } catch (e) {
      return reply({ content: [{ type: "text", text: "Error: " + (e instanceof Error ? e.message : String(e)) }], isError: true });
    }
  }
  return fail(-32601, "Method not found");
}

// ── 관리자
async function isAdmin(u: User): Promise<boolean> {
  if (!u.email) return false;
  const rows = await db("/rest/v1/studio_admins?email=eq." + encodeURIComponent(u.email.toLowerCase()) + "&select=email");
  return rows.length > 0;
}
async function handleAdmin(u: User, b: Row): Promise<[number, Row]> {
  if (!(await isAdmin(u))) return [403, { error: "forbidden" }];
  if (b.action === "admin-stats") {
    const failed = await db("/rest/v1/studio_jobs?status=eq.FAILED&order=created_at.desc&limit=20&select=id,user_id,model,error,created_at");
    return [200, { stats: await rpc("studio_admin_stats", {}), failed }];
  }
  if (b.action === "admin-user") {
    const id = await rpc("studio_admin_find_user", { p_email: String(b.email ?? "").slice(0, 200) });
    if (!id) return [404, { error: "not_found" }];
    const [profile] = await db("/rest/v1/studio_profiles?user_id=eq." + id + "&select=credits,created_at");
    const ledger = await db("/rest/v1/studio_ledger?user_id=eq." + id + "&order=created_at.desc&limit=30&select=delta,balance,reason,ref,created_at");
    const jobs = await db("/rest/v1/studio_jobs?user_id=eq." + id + "&order=created_at.desc&limit=30&select=id,model,status,cost,refunded,error,created_at");
    const payments = await db("/rest/v1/studio_payments?user_id=eq." + id + "&order=created_at.desc&limit=30&select=provider,order_id,amount,currency,credits,status,created_at");
    return [200, { user: { id, email: b.email, credits: profile?.credits ?? 0 }, ledger, jobs, payments }];
  }
  if (b.action === "admin-adjust") {
    const delta = Number(b.delta);
    if (!UUID_RE.test(String(b.userId)) || !Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1000000) return [400, { error: "invalid_request" }];
    const balance = await rpc("studio_adjust", { p_user: b.userId, p_delta: delta, p_ref: ("admin:" + u.email + ":" + String(b.note ?? "")).slice(0, 200) });
    return [200, { balance }];
  }
  return [400, { error: "invalid_request" }];
}

// ── 진입점
Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  try {
    if (url.searchParams.get("webhook") === "fal") return await handleFalWebhook(req, url);
    if (url.searchParams.has("mcp") || url.pathname.endsWith("/mcp")) return await handleMcp(req);
  } catch (e) {
    console.error("studio hook/mcp error", e instanceof Error ? e.message : e);
    return json("*", { error: "unavailable" }, 503);
  }

  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });
  if (req.method === "GET") return json(origin, { configured: Boolean(env("FAL_KEY")), models: catalogPublic() });
  if (req.method !== "POST") return json(origin, { error: "method_not_allowed" }, 405);

  const user = await userFromJwt(req);
  if (!user) return json(origin, { error: "login_required" }, 401);
  if (!underLimit(user.id)) return json(origin, { error: "rate_limited" }, 429);

  let b: Row;
  try {
    const text = await req.text();
    if (text.length > MAX_MEDIA_BYTES * 1.4 + 50000) return json(origin, { error: "payload_too_large" }, 413);
    b = JSON.parse(text);
    if (!b || typeof b !== "object") throw new Error();
  } catch {
    return json(origin, { error: "invalid_request" }, 400);
  }

  try {
    if (typeof b.action === "string" && b.action.startsWith("admin-")) {
      if (b.action === "admin-check") return json(origin, { admin: await isAdmin(user) });
      const [st, body] = await handleAdmin(user, b);
      return json(origin, body, st);
    }
    if (b.action === "apikey-create") {
      const name = String(b.name ?? "").trim().slice(0, 40) || "MCP";
      const raw = new Uint8Array(20); crypto.getRandomValues(raw);
      const key = "vs_" + Array.from(raw, (x) => x.toString(16).padStart(2, "0")).join("");
      const [row] = await db("/rest/v1/studio_api_keys", {
        method: "POST", prefer: "return=representation",
        body: { user_id: user.id, name, prefix: key.slice(0, 10), key_hash: await sha256(key) },
      });
      return json(origin, { key, id: row.id, name: row.name, prefix: row.prefix, created_at: row.created_at });
    }
    if (b.action === "apikey-revoke") {
      if (!UUID_RE.test(String(b.id))) return json(origin, { error: "invalid_request" }, 400);
      await db("/rest/v1/studio_api_keys?id=eq." + b.id + "&user_id=eq." + user.id, { method: "PATCH", body: { revoked_at: new Date().toISOString() } });
      return json(origin, { ok: true });
    }

    if (!env("FAL_KEY") && (b.action === "generate" || b.action === "status")) return json(origin, { error: "not_configured" }, 503);
    if (b.action === "generate") {
      const r = await createJob(user.id, String(b.model), b.params ?? {});
      return json(origin, r.body, r.status);
    }
    if (b.action === "status") {
      return json(origin, { jobs: await jobsStatus(user.id, Array.isArray(b.ids) ? b.ids.map(String) : []) });
    }
    if (b.action === "delete" || b.action === "restore") {
      if (!UUID_RE.test(String(b.id))) return json(origin, { error: "invalid_request" }, 400);
      const rows = await db("/rest/v1/studio_jobs?id=eq." + b.id + "&user_id=eq." + user.id, {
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
