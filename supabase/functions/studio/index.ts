// 레마 생성 함수 — 이미지·영상·오디오·도구를 fal.ai 큐로 보낸다.
// 크레딧은 제출 전에 차감하고, 제출 실패·생성 실패 시 한 번만 환불한다.
//
// 시크릿: FAL_KEY (필수), STUDIO_WEBHOOK_SECRET (선택). SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY 는 플랫폼이 넣어 준다.
// 배포:   supabase functions deploy studio --no-verify-jwt   (인증은 함수 안에서: 사용자 JWT, API 키, 웹훅 토큰)
// 경로:   GET 카탈로그 · POST 생성/상태/삭제/API키/관리자 · ?webhook=fal (fal 완료 알림)
//         /mcp, /mcp/<API키> (MCP 서버) · /api/v1/* (REST API, GPT Actions) · /openapi.json
// 주의:   fal 모델 ID는 자주 바뀐다. 배포 전에 https://fal.ai/models 에서 CATALOG의 endpoint를 확인할 것.

// 운영 출처만 허용. 로컬 개발·테스트 출처는 STUDIO_DEV_ORIGINS(쉼표 구분)로만 켠다
const SITE_ORIGINS = new Set(["https://aiaijungle.github.io", "https://rhemastudio.ai", "https://www.rhemastudio.ai",
  ...(Deno.env.get("STUDIO_DEV_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter((s) => /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(s))]);
const FAL_QUEUE = "https://queue.fal.run/";
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;

type Kind = "image" | "video" | "audio" | "tool";
type FieldType = "text" | "image" | "video" | "select" | "number";
interface Field {
  key: string; type: FieldType; label: string; required?: boolean;
  max?: number; min?: number; options?: (string | number)[]; default?: string | number;
}
// 모델별 크레딧 단가 (가격 원칙은 비공개 운영 문서).
// 가격 출처: 각 모델의 https://fal.ai/models/<id>/llms.txt (2026-12-01 확인)
interface Price {
  unit: "item" | "second" | "kchar" | "minute"; // 건당 · 초당 · 1000자당 · 분당(올림)
  base?: number;                               // by 가 없을 때 단가
  by?: string;                                 // 단가를 바꾸는 입력 (예: resolution)
  table?: Record<string, number>;
}
interface Model {
  id: string; kind: Kind; label: string; desc: string;
  endpoint: string; endpointWithImage?: string;
  price: Price;
  fields: Field[];
  build: (v: Record<string, unknown>) => Record<string, unknown>;
  // 비디오 스튜디오 탭 (없으면 텍스트→비디오·이미지→비디오 공용)
  mode?: "ref" | "edit" | "extend" | "motion";
  // 올린 영상 길이로 과금: 서버가 MP4 헤더에서 길이를 읽어 v.duration(초)에 넣는다
  probe?: { key: string; min: number; max: number };
  buildWithImage?: (v: Record<string, unknown>) => Record<string, unknown>;
  hidden?: boolean;   // 일반 도구 목록에는 숨김 (솔루션 메이커·AI 에이전트용)
  parse?: (raw: Record<string, unknown>) => [Record<string, unknown>, string | null];   // fields 대신 쓰는 검사
}

// ── 영상 합치기(FFmpeg compose) 입력 검사: 우리 저장소·fal 결과 주소만, 트랙 4개·키프레임 40개·5분까지
function okMediaUrl(u: unknown): boolean {
  if (typeof u !== "string" || u.length > 2000) return false;
  try {
    const x = new URL(u);
    if (x.protocol !== "https:" || x.username || x.port) return false;
    const sb = new URL(Deno.env.get("SUPABASE_URL") || "https://invalid.local").hostname;
    return (x.hostname === sb && (x.pathname.startsWith("/storage/v1/object/public/studio-outputs/") || x.pathname.startsWith("/storage/v1/object/sign/" + PRIV_BUCKET + "/"))) ||
      x.hostname === "fal.media" || x.hostname.endsWith(".fal.media");
  } catch { return false; }
}
// 공급사 결과물 호스트(fal.media)만 재저장 대상으로 허용
function isFalMedia(u: unknown): u is string {
  try { const x = new URL(String(u)); return x.protocol === "https:" && !x.port && (x.hostname === "fal.media" || x.hostname.endsWith(".fal.media")); } catch { return false; }
}
function parseCompose(raw: Record<string, unknown>): [Record<string, unknown>, string | null] {
  const tracks = raw.tracks;
  if (!Array.isArray(tracks) || !tracks.length || tracks.length > 4) return [{}, "invalid_tracks"];
  let visual = 0, end = 0;
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i] as Record<string, unknown>;
    const type = String(tr?.type ?? "");
    if (!["video", "image", "audio"].includes(type)) return [{}, "invalid_tracks"];
    if (type !== "audio") visual++;
    const kfs = tr.keyframes;
    if (!Array.isArray(kfs) || !kfs.length || kfs.length > 40) return [{}, "invalid_tracks"];
    const keyframes = [];
    for (const k of kfs as Record<string, unknown>[]) {
      const ts = Number(k?.timestamp), du = Number(k?.duration);
      if (!okMediaUrl(k?.url) || !Number.isFinite(ts) || !Number.isFinite(du) || ts < 0 || du <= 0 || ts + du > 300000) return [{}, "invalid_tracks"];
      end = Math.max(end, ts + du);
      keyframes.push({ url: k.url, timestamp: Math.round(ts), duration: Math.round(du) });
    }
    out.push({ id: type + i, type, keyframes });
  }
  if (visual !== 1) return [{}, "invalid_tracks"];
  return [{ tracks: out, seconds: Math.ceil(end / 1000) }, null];
}

const ASPECTS_IMG = ["1:1", "16:9", "9:16", "4:3", "3:4"];
const IMAGE_SIZE: Record<string, string> = {
  "1:1": "square_hd", "16:9": "landscape_16_9", "9:16": "portrait_16_9", "4:3": "landscape_4_3", "3:4": "portrait_4_3",
};
const prompt = (max = 20000, label = "프롬프트"): Field => ({ key: "prompt", type: "text", label, required: true, max });
const optImage: Field = { key: "image", type: "image", label: "시작 이미지 (선택)" };
const needImage: Field = { key: "image", type: "image", label: "이미지", required: true };
const needVideo = (label = "영상"): Field => ({ key: "video", type: "video", label, required: true });
const refImg = (n: number, required = false): Field => ({ key: n === 1 ? "image" : "image" + n, type: "image", label: "참고 이미지 " + n + (required ? "" : " (선택)"), required });
const aspectImg: Field = { key: "aspect", type: "select", label: "화면비", options: ASPECTS_IMG, default: "1:1" };
const sel = (key: string, label: string, options: (string | number)[], def?: string | number): Field =>
  ({ key, type: "select", label, options, default: def ?? options[0] });
const negative: Field = { key: "negative", type: "text", label: "네거티브 프롬프트", max: 1000 };
const opt = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));

const CATALOG: Model[] = [
  // ── 이미지
  { id: "flux-schnell", kind: "image", label: "Flux Schnell", desc: "빠르고 저렴한 초안", endpoint: "fal-ai/flux/schnell",
    price: { unit: "item", base: 1 }, fields: [prompt(), aspectImg],
    build: (v) => ({ prompt: v.prompt, image_size: IMAGE_SIZE[v.aspect as string], num_images: 1 }) },
  { id: "flux-dev", kind: "image", label: "Flux Dev", desc: "디테일이 좋은 범용 모델", endpoint: "fal-ai/flux/dev",
    price: { unit: "item", base: 4 }, fields: [prompt(), aspectImg],
    build: (v) => ({ prompt: v.prompt, image_size: IMAGE_SIZE[v.aspect as string], num_images: 1 }) },
  { id: "seedream", kind: "image", label: "Seedream 4", desc: "한글 텍스트·포스터에 강함", endpoint: "fal-ai/bytedance/seedream/v4/text-to-image",
    price: { unit: "item", base: 4 }, fields: [prompt(), aspectImg],
    build: (v) => ({ prompt: v.prompt, image_size: IMAGE_SIZE[v.aspect as string], num_images: 1 }) },
  { id: "image-edit", kind: "image", label: "이미지 편집", desc: "올린 이미지를 문장으로 고치기", endpoint: "fal-ai/flux-pro/kontext",
    price: { unit: "item", base: 6 }, fields: [needImage, prompt(4000, "무엇을 바꿀까요?")],
    build: (v) => ({ prompt: v.prompt, image_url: v.image }) },
  { id: "character-sheet", kind: "image", label: "캐릭터 시트", desc: "같은 인물의 앞·옆·뒤 모습 한 장", endpoint: "fal-ai/flux/dev",
    price: { unit: "item", base: 4 }, fields: [prompt(4000, "캐릭터 설명")],
    build: (v) => ({
      prompt: "character reference sheet, same character shown in front view, three-quarter view, side view and back view, " +
        "full body, neutral pose, plain light gray background, consistent outfit and face, clean studio lighting. Character: " + v.prompt,
      image_size: "landscape_16_9", num_images: 1,
    }) },

  // ── 영상 (모두 초당 과금)
  { id: "seedance-fast", kind: "video", label: "Seedance 2.0 Fast", desc: "가성비 좋은 기본 영상 · 소리 포함",
    endpoint: "bytedance/seedance-2.0/fast/text-to-video", endpointWithImage: "bytedance/seedance-2.0/fast/image-to-video",
    price: { unit: "second", by: "resolution", table: { "480p": 15, "720p": 33 } },
    fields: [prompt(), optImage, sel("aspect", "화면비", ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]),
      sel("duration", "길이(초)", [4, 5, 6, 8, 10, 12, 15], 5), sel("resolution", "해상도", ["480p", "720p"], "480p")],
    build: (v) => opt({ prompt: v.prompt, image_url: v.image, aspect_ratio: v.image ? "auto" : v.aspect,
      duration: String(v.duration), resolution: v.resolution, generate_audio: true }) },
  { id: "seedance-pro", kind: "video", label: "Seedance 2.0", desc: "최고 품질 · 1080p · 소리 포함",
    endpoint: "bytedance/seedance-2.0/text-to-video", endpointWithImage: "bytedance/seedance-2.0/image-to-video",
    price: { unit: "second", by: "resolution", table: { "480p": 18, "720p": 41, "1080p": 91 } },
    fields: [prompt(), optImage, sel("aspect", "화면비", ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]),
      sel("duration", "길이(초)", [4, 5, 6, 8, 10, 12, 15], 5), sel("resolution", "해상도", ["480p", "720p", "1080p"], "720p")],
    build: (v) => opt({ prompt: v.prompt, image_url: v.image, aspect_ratio: v.image ? "auto" : v.aspect,
      duration: String(v.duration), resolution: v.resolution, generate_audio: true }) },
  { id: "kling", kind: "video", label: "Kling 3.0 Pro", desc: "역동적인 움직임",
    endpoint: "fal-ai/kling-video/v3/pro/text-to-video", endpointWithImage: "fal-ai/kling-video/v3/pro/image-to-video",
    price: { unit: "second", by: "audio", table: { off: 15, on: 23 } },
    fields: [prompt(), optImage, sel("aspect", "화면비", ["16:9", "9:16", "1:1"]), sel("duration", "길이(초)", [5, 10, 15]),
      sel("audio", "소리", ["off", "on"]), negative],
    build: (v) => opt({ prompt: v.prompt, aspect_ratio: v.aspect, duration: String(v.duration), generate_audio: v.audio === "on", negative_prompt: v.negative }),
    buildWithImage: (v) => opt({ prompt: v.prompt, start_image_url: v.image, duration: String(v.duration), generate_audio: v.audio === "on", negative_prompt: v.negative }) },
  { id: "hailuo", kind: "video", label: "MiniMax H3", desc: "자연스러운 물리 표현 · 2K",
    endpoint: "minimax/h3/text-to-video", endpointWithImage: "minimax/h3/image-to-video",
    price: { unit: "second", by: "resolution", table: { "768P": 8, "2K": 18 } },
    fields: [prompt(), optImage, sel("aspect", "화면비", ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]), sel("duration", "길이(초)", [5, 10, 15]),
      sel("resolution", "해상도", ["768P", "2K"])],
    build: (v) => opt({ prompt: v.prompt, image_url: v.image, aspect_ratio: v.image ? undefined : v.aspect, duration: Number(v.duration), resolution: v.resolution }) },
  { id: "veo", kind: "video", label: "Veo 3.1 Fast", desc: "구글 영상 모델 · 소리 포함",
    endpoint: "fal-ai/veo3.1/fast", endpointWithImage: "fal-ai/veo3.1/fast/image-to-video",
    price: { unit: "second", base: 20 },
    fields: [prompt(), optImage, sel("aspect", "화면비", ["16:9", "9:16"]), sel("duration", "길이(초)", [4, 6, 8], 8),
      sel("resolution", "해상도", ["720p", "1080p"]), negative],
    build: (v) => opt({ prompt: v.prompt, image_url: v.image, aspect_ratio: v.aspect, duration: v.duration + "s", resolution: v.resolution,
      generate_audio: true, negative_prompt: v.negative }) },

  // ── 비디오 스튜디오 탭: 레퍼런스 · 편집 · 확장 · 모션 따라하기
  { id: "seedance-ref", kind: "video", mode: "ref", label: "Seedance 2.0 레퍼런스", desc: "참고 이미지 속 인물·제품·스타일을 그대로 살려 영상으로 · 소리 포함",
    endpoint: "bytedance/seedance-2.0/fast/reference-to-video",
    price: { unit: "second", by: "resolution", table: { "480p": 15, "720p": 33 } },
    fields: [refImg(1, true), refImg(2), refImg(3), prompt(20000, "장면 설명 (@Image1, @Image2 로 참고 이미지를 부를 수 있어요)"),
      sel("aspect", "화면비", ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]), sel("duration", "길이(초)", [4, 5, 6, 8, 10, 12, 15], 5),
      sel("resolution", "해상도", ["480p", "720p"], "480p")],
    build: (v) => opt({ prompt: v.prompt, image_urls: [v.image, v.image2, v.image3].filter(Boolean), aspect_ratio: v.aspect,
      duration: String(v.duration), resolution: v.resolution, generate_audio: true }) },
  { id: "video-edit", kind: "video", mode: "edit", label: "Kling O1 비디오 편집", desc: "올린 영상을 문장으로 고치기 (배경·옷·소품 바꾸기) · 3~10초 영상",
    endpoint: "fal-ai/kling-video/o1/video-to-video/edit", probe: { key: "video", min: 3, max: 10 },
    price: { unit: "second", base: 23 },
    fields: [needVideo("원본 영상 (MP4 · 3~10초 · 720p 이상)"), refImg(1), prompt(2500, "무엇을 바꿀까요?"), sel("keep", "원본 소리", ["on", "off"])],
    build: (v) => opt({ prompt: v.prompt, video_url: v.video, image_urls: v.image ? [v.image] : undefined, keep_audio: v.keep === "on" }) },
  { id: "video-extend", kind: "video", mode: "extend", label: "Veo 3.1 비디오 확장", desc: "영상 끝에서 이어지는 7초를 새로 만들기 · 소리 포함",
    endpoint: "fal-ai/veo3.1/fast/extend-video",
    price: { unit: "second", base: 20 },
    fields: [needVideo("이어 붙일 영상 (MP4 · 720p/1080p · 16:9 또는 9:16)"), prompt(4000, "이어질 장면 설명"), sel("duration", "늘릴 길이(초)", [7])],
    build: (v) => ({ prompt: v.prompt, video_url: v.video, duration: "7s", resolution: "720p", generate_audio: true }) },
  { id: "motion", kind: "video", mode: "motion", label: "모션 따라하기", desc: "춤·동작 영상의 움직임을 내 캐릭터 사진에 그대로 입히기 (Kling 2.6)",
    endpoint: "fal-ai/kling-video/v2.6/standard/motion-control", probe: { key: "video", min: 2, max: 30 },
    price: { unit: "second", base: 10 },
    fields: [needVideo("동작 영상 (MP4 · 30초 이하 · 전신 또는 상반신)"), { key: "image", type: "image", label: "캐릭터 사진", required: true },
      { key: "prompt", type: "text", label: "추가 설명 (선택)", max: 2500 }, sel("follow", "방향 기준", ["video", "image"]), sel("keep", "원본 소리", ["on", "off"])],
    build: (v) => opt({ prompt: v.prompt, image_url: v.image, video_url: v.video, character_orientation: v.follow, keep_original_sound: v.keep === "on" }) },

  // ── 오디오
  { id: "tts", kind: "audio", label: "음성 (TTS)", desc: "대본을 자연스러운 목소리로 · 한국어·일본어·영어", endpoint: "fal-ai/minimax/speech-02-hd",
    price: { unit: "kchar", base: 14 },
    fields: [{ key: "text", type: "text", label: "읽을 대본", required: true, max: 5000 },
      sel("voice", "목소리", ["Calm_Woman", "Wise_Woman", "Lively_Girl", "Friendly_Person", "Deep_Voice_Man", "Casual_Guy", "Patient_Man", "Elegant_Man"]),
      sel("speed", "속도", [0.8, 1, 1.2], 1)],
    build: (v) => ({ text: v.text, voice_setting: { voice_id: v.voice, speed: Number(v.speed) }, language_boost: "auto", output_format: "url" }) },
  { id: "music", kind: "audio", label: "배경음악", desc: "분위기만 쓰면 BGM 생성", endpoint: "fal-ai/stable-audio",
    price: { unit: "item", base: 4 }, fields: [prompt(2000, "음악 분위기"), sel("seconds", "길이(초)", [10, 30, 47], 30)],
    build: (v) => ({ prompt: v.prompt, seconds_total: Number(v.seconds) }) },

  // ── 빠른 도구
  { id: "remove-bg", kind: "tool", label: "배경 제거", desc: "피사체만 남기고 투명 배경", endpoint: "fal-ai/birefnet",
    price: { unit: "item", base: 1 }, fields: [needImage], build: (v) => ({ image_url: v.image, output_format: "png" }) },
  { id: "upscale", kind: "tool", label: "고화질 변환", desc: "해상도 2배·4배", endpoint: "fal-ai/esrgan",
    price: { unit: "item", base: 1 }, fields: [needImage, sel("scale", "배율", [2, 4], 2)],
    build: (v) => ({ image_url: v.image, scale: Number(v.scale) }) },
  { id: "interpolate", kind: "tool", label: "프레임 보간", desc: "끊기는 영상을 부드럽게", endpoint: "fal-ai/rife/video",
    price: { unit: "item", base: 6 }, fields: [{ key: "video", type: "video", label: "영상", required: true }],
    build: (v) => ({ video_url: v.video }) },
  { id: "dubbing", kind: "tool", label: "영상 번역", desc: "말소리를 다른 언어 목소리로 바꾸기 (ElevenLabs 더빙) · 1분 단위 과금",
    endpoint: "fal-ai/elevenlabs/dubbing", probe: { key: "video", min: 1, max: 300 },
    price: { unit: "minute", base: 80 },
    fields: [needVideo("말하는 영상 (MP4 · 5분 이하)"), sel("lang", "바꿀 언어", ["en", "ko", "ja", "zh", "es", "fr", "de", "pt", "vi", "id"])],
    build: (v) => ({ video_url: v.video, target_lang: v.lang, highest_resolution: true }) },
  { id: "reframe", kind: "tool", label: "세로 영상 변환", desc: "가로 영상을 쇼츠·릴스용 세로로 (빈 곳은 AI가 채움) · 소리 유지",
    endpoint: "minimax/h3-max/reframe-video", probe: { key: "video", min: 1, max: 60 },
    price: { unit: "second", by: "resolution", table: { "480p": 7, "768p": 11, "1080p": 22 } },
    fields: [needVideo("원본 영상 (MP4 · 60초 이하)"), sel("aspect", "바꿀 화면비", ["9:16", "1:1", "3:4", "16:9"]),
      sel("resolution", "해상도", ["480p", "768p", "1080p"], "768p")],
    build: (v) => ({ video_url: v.video, aspect_ratio: v.aspect, resolution: v.resolution }) },
  { id: "compose", kind: "tool", hidden: true, label: "영상 합치기", desc: "장면 영상·슬라이드 이미지·음성·음악을 한 편의 MP4로 합치기 (솔루션 메이커용)",
    endpoint: "fal-ai/ffmpeg-api/compose", price: { unit: "item", base: 2 }, fields: [], parse: parseCompose,
    build: (v) => ({ tracks: v.tracks }) },
  { id: "depth", kind: "tool", label: "뎁스 맵", desc: "사진의 거리감을 흑백 깊이 지도로 (3D·합성용)", endpoint: "fal-ai/image-preprocessors/depth-anything/v2",
    price: { unit: "item", base: 1 }, fields: [needImage], build: (v) => ({ image_url: v.image }) },
];
const BY_ID = new Map(CATALOG.map((m) => [m.id, m]));

// 크레딧 계산 (화면도 같은 규칙을 쓴다)
function costOf(m: Model, v: Record<string, unknown>): number {
  const p = m.price;
  const rate = p.by ? (p.table?.[String(v[p.by])] ?? 0) : (p.base ?? 0);
  if (p.unit === "second") return rate * Number(v.duration || 0);
  if (p.unit === "minute") return rate * Math.max(1, Math.ceil(Number(v.duration || 0) / 60));
  if (p.unit === "kchar") return rate * Math.max(1, Math.ceil(String(v.text ?? "").length / 1000));
  return rate;
}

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

interface User { id: string; email: string; emailConfirmed?: boolean }
async function userFromJwt(req: Request): Promise<User | null> {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || auth.startsWith("Bearer vs_")) return null;
  const res = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: auth, apikey: env("SUPABASE_ANON_KEY") }, signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const u = await res.json().catch(() => null);
  return typeof u?.id === "string" ? { id: u.id, email: String(u.email ?? ""), emailConfirmed: !!(u.email_confirmed_at ?? u.confirmed_at) } : null;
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

// ── 영상 길이 읽기 (MP4/MOV의 moov→mvhd). 올린 영상(data:) 또는 공개 https 주소 (IP·내부 주소는 거부)
function mp4Seconds(b: Uint8Array): number | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const walk = (start: number, end: number, want: string): [number, number] | null => {
    let i = start;
    while (i + 8 <= end) {
      let size = dv.getUint32(i);
      const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
      let head = 8;
      if (size === 1) { if (i + 16 > end) return null; size = Number(dv.getBigUint64(i + 8)); head = 16; }
      else if (size === 0) size = end - i;
      if (size < head || i + size > end) return null;
      if (type === want) return [i + head, i + size];
      i += size;
    }
    return null;
  };
  try {
    const moov = walk(0, b.length, "moov");
    if (!moov) return null;
    const mvhd = walk(moov[0], moov[1], "mvhd");
    if (!mvhd) return null;
    const o = mvhd[0];
    const ver = b[o];
    const scale = ver === 1 ? dv.getUint32(o + 20) : dv.getUint32(o + 12);
    const dur = ver === 1 ? Number(dv.getBigUint64(o + 24)) : dv.getUint32(o + 16);
    if (!scale) return null;
    const sec = dur / scale;
    return Number.isFinite(sec) && sec > 0 ? sec : null;
  } catch { return null; }
}
function publicHttps(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.protocol !== "https:" || x.username || x.password || (x.port && x.port !== "443")) return false;
    const h = x.hostname.toLowerCase();
    if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return false;   // IP 주소 금지
    return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|svc|cluster)$/.test(h) && !h.endsWith(".supabase.internal");
  } catch { return false; }
}
// 사설·루프백·링크로컬·CGNAT·멀티캐스트·미지정 주소면 true (DNS 결과 검사용). 모르는 형식도 막는다
export function isPrivateIp(ip: string): boolean {
  let a = String(ip ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const v4 = (s: string): number[] | null => {
    const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const n = m.slice(1).map(Number);
    return n.every((x) => x <= 255) ? n : null;
  };
  const priv4 = ([x, y]: number[]) => x === 0 || x === 10 || x === 127 || x >= 224 ||
    (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
  const q = v4(a);
  if (q) return priv4(q);
  if (!a.includes(":")) return true;
  // 끝이 점 표기 IPv4면 16진 두 그룹으로 바꾼다 (::ffff:10.0.0.1)
  const tail = a.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const t = v4(tail[2]); if (!t) return true;
    a = tail[1] + ((t[0] << 8) | t[1]).toString(16) + ":" + ((t[2] << 8) | t[3]).toString(16);
  }
  const parts = a.split("::");
  if (parts.length > 2) return true;
  const head = parts[0] ? parts[0].split(":") : [];
  const rest = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const fill = parts.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (parts.length === 1 && head.length !== 8)) return true;
  const g = [...head, ...Array(fill).fill("0"), ...rest].map((h) => /^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN);
  if (g.length !== 8 || g.some((x) => Number.isNaN(x))) return true;
  if (g.every((x) => x === 0)) return true;                                   // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true;         // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true;                                // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true;                                // fe80::/10
  if ((g[0] & 0xff00) === 0xff00) return true;                                // ff00::/8 멀티캐스트
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) // ::ffff:a.b.c.d, ::a.b.c.d
    return priv4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  return false;
}
// 호스트 이름을 실제로 풀어 보고, 하나라도 내부 주소면 거부한다 (공개 이름이 내부 IP를 가리키는 경우 차단)
async function resolvesPublic(host: string): Promise<boolean> {
  const ips: string[] = [];
  for (const t of ["A", "AAAA"] as const) {
    try { ips.push(...(await Deno.resolveDns(host, t)).map(String)); } catch { /* 해당 레코드 없음 */ }
  }
  return ips.length > 0 && !ips.some(isPrivateIp);
}
const PROBE_MAX_BYTES = 60 * 1024 * 1024;
// 공개 주소만 받아 온다: 리다이렉트를 직접 따라가며 매 단계 주소와 DNS 결과를 다시 검사한다 (내부 주소로 넘기는 리다이렉트 차단)
export async function fetchPublic(u: string, ms: number): Promise<Response | null> {
  let cur = u;
  for (let hop = 0; hop < 4; hop++) {
    if (!publicHttps(cur)) return null;
    if (!(await resolvesPublic(new URL(cur).hostname))) return null;
    const res = await fetch(cur, { redirect: "manual", signal: AbortSignal.timeout(ms) });
    if (res.status < 300 || res.status >= 400) return res;
    const loc = res.headers.get("location");
    await res.body?.cancel().catch(() => {});
    if (!loc) return null;
    try { cur = new URL(loc, cur).href; } catch { return null; }
  }
  return null;
}
// 본문을 max 바이트까지만 읽는다 (길이 헤더가 없거나 거짓이어도 메모리를 넘치지 않게)
async function readCapped(res: Response, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(res.headers.get("content-length") ?? 0) > max) { await res.body?.cancel().catch(() => {}); return null; }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
async function videoSeconds(v: unknown): Promise<number | null> {
  if (typeof v !== "string") return null;
  const m = v.match(/^data:video\/(mp4|quicktime);base64,(.*)$/s);
  if (m) {
    try { return mp4Seconds(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))); } catch { return null; }
  }
  try {
    const res = await fetchPublic(v, 20000);
    if (!res?.ok) { await res?.body?.cancel().catch(() => {}); return null; }
    const buf = await readCapped(res, PROBE_MAX_BYTES);
    return buf ? mp4Seconds(buf) : null;
  } catch { return null; }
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


// deno-lint-ignore no-explicit-any
function pickOutput(o: Record<string, any>): { url: string; type: string } | null {
  const cands: [unknown, string][] = [
    [o?.video?.url, "video"], [o?.videos?.[0]?.url, "video"], [o?.video_url, "video"],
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
// ── 고객 결과물 비공개 보관 (STUDIO_PRIVATE_MEDIA=1 일 때). 끄면 예전 공개 버킷 동작 그대로 → 되돌리기 = 설정 끄기
const PRIV_BUCKET = "studio-private";
const privateMedia = () => env("STUDIO_PRIVATE_MEDIA") === "1";
const SIGN_SEC = 3600, SHARE_SIGN_SEC = 600;
async function signPath(path: string, sec = SIGN_SEC): Promise<string | null> {
  if (!/^[A-Za-z0-9/_.-]{1,300}$/.test(path) || path.includes("..")) return null;
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  try {
    const r = await fetch(env("SUPABASE_URL") + "/storage/v1/object/sign/" + PRIV_BUCKET + "/" + path, {
      method: "POST", headers: { Authorization: "Bearer " + key, apikey: key, "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: sec }), signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    const d = await r.json().catch(() => ({}));
    const u = String(d.signedURL ?? d.signedUrl ?? "");
    return u.startsWith("/") ? env("SUPABASE_URL") + "/storage/v1" + u : null;
  } catch { return null; }
}
// 응답용 작업: 비공개 경로가 있으면 주인에게만 짧게 쓰는 서명 주소를 붙인다. 공급사 원본 주소는 절대 내보내지 않음
async function signedJob(j: Row): Promise<Row> {
  const pj = publicJob(j);
  const o = pj.output;
  if (o && typeof o === "object") {
    const out: Row = { ...o };
    delete out.source;
    if (out.path && !out.url) { const u = await signPath(String(out.path)); if (u) out.url = u; }
    pj.output = out;
  }
  return pj;
}
async function persistPrivate(userId: string, jobId: string, media: { url: string; type: string }): Promise<Row> {
  const fail = { type: media.type, error: "storage_failed" };   // 저장 실패 → 공개 링크 없음, 원본 주소는 서버 칸(provider_output_url)에만
  try {
    const src = await fetch(media.url, { signal: AbortSignal.timeout(60000) });
    if (!src.ok) { await src.body?.cancel().catch(() => {}); return fail; }
    const len = Number(src.headers.get("content-length") ?? "0");
    if (len > STORE_LIMIT) { await src.body?.cancel().catch(() => {}); return fail; }
    const ctype = (src.headers.get("content-type") ?? "").split(";")[0].trim();
    const ext = EXT[ctype] ?? (media.type === "video" ? "mp4" : media.type === "audio" ? "mp3" : "png");
    const body = await src.arrayBuffer();
    if (body.byteLength > STORE_LIMIT) return fail;
    const path = `${userId}/${jobId}.${ext}`;
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    const up = await fetch(env("SUPABASE_URL") + "/storage/v1/object/" + PRIV_BUCKET + "/" + path, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, apikey: key, "Content-Type": ctype || "application/octet-stream", "x-upsert": "true" },
      body, signal: AbortSignal.timeout(60000),
    });
    if (!up.ok) { console.error("private upload failed", up.status); return fail; }
    return { type: media.type, path };
  } catch (e) {
    console.error("persist private failed", e instanceof Error ? e.message : e);
    return fail;
  }
}
async function persist(userId: string, jobId: string, media: { url: string; type: string }) {
  if (privateMedia()) return await persistPrivate(userId, jobId, media);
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
  } else if (s.status >= 400 && s.status < 500 && s.status !== 429) {   // 5xx는 일시 장애: 다음 확인 때 다시 본다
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

// ── 금지 프롬프트 1차 차단 (성적·아동·딥페이크). 모델사 안전 필터와 별개로 서버에서 먼저 막는다.
const BLOCKED = [
  /child\s*porn|\bcsam\b|\bloli|\bshota|underage\s*(sex|nude|naked)|minor\s*(sex|nude|naked)/i,
  /\bnud(e|ity)\b|\bnaked\b|\bnsfw\b|\bporn|\bhentai\b|\bsex(ual)?\s*(act|scene|video)|\bundress|\bnudify|\bstrip\s*(her|him|them)\b/i,
  /\bdeep\s*-?fake|\bface\s*swap/i,
  /아동\s*(포르노|음란|성적|성행위|성착취)|미성년자?\s*(누드|음란|성적|성행위)|로리|쇼타|누드|나체|알몸|포르노|야동|음란|성관계|섹스|노출\s*사진|딥\s*페이크|얼굴\s*합성/,
  /児童ポルノ|ロリ|ヌード|裸体|全裸|ポルノ|エロ|性行為|ディープフェイク/,
];
function blockedText(v: Record<string, unknown>): boolean {
  for (const val of Object.values(v)) {
    if (typeof val !== "string" || val.startsWith("data:") || /^https:\/\//.test(val)) continue;
    if (BLOCKED.some((re) => re.test(val))) return true;
  }
  return false;
}

// ── 월 무료 사용 한도: studio_settings.monthly_budget_usd (보수적으로 환산)
// 무료 사용자(결제 이력 없음)의 이번 달 사용분에만 적용한다. 결제한 고객은 막지 않는다.
const USD_PER_CREDIT = 0.0075;
let budgetCache: { at: number; credits: number | null } | null = null;
async function monthlyBudgetCredits(): Promise<number | null> {
  if (budgetCache && Date.now() - budgetCache.at < 60000) return budgetCache.credits;
  const rows = await db("/rest/v1/studio_settings?key=eq.monthly_budget_usd&select=value");
  const usd = Number(rows?.[0]?.value);
  const credits = Number.isFinite(usd) && usd > 0 ? Math.floor(usd / USD_PER_CREDIT) : null;
  budgetCache = { at: Date.now(), credits };
  return credits;
}
async function overBudget(user: string, cost: number): Promise<boolean> {
  try {
    const limit = await monthlyBudgetCredits();
    if (limit === null) return false;
    if (await rpc("studio_is_paying", { p_user: user }) === true) return false;
    const used = Number(await rpc("studio_month_free_cost", {})) || 0;
    return used + cost > limit;
  } catch (e) {
    console.error("budget check failed", e instanceof Error ? e.message : e);
    return true; // 확인 못 하면 막는다 (비용 안전 우선)
  }
}

// ── 동시 생성 한도: 무료 2개, 결제 고객 4개 (1시간 넘게 멈춘 작업은 세지 않는다)
async function runningCount(user: string): Promise<number> {
  const since = new Date(Date.now() - 3600000).toISOString();
  const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user + "&status=in.(IN_QUEUE,IN_PROGRESS)&deleted_at=is.null&created_at=gt." + since + "&select=id");
  return Array.isArray(rows) ? rows.length : 0;
}
async function concurrencyCap(user: string): Promise<number> {
  try { return await rpc("studio_is_paying", { p_user: user }) === true ? 4 : 2; } catch { return 2; }
}

const PUBLIC_JOB = "id,kind,model,input,status,cost,refunded,output,error,deleted_at,created_at,updated_at";
const publicJob = (j: Row) => Object.fromEntries(PUBLIC_JOB.split(",").map((k) => [k, j[k]]));

// ── 생성 (브라우저·MCP 공용)
async function createJob(user: string, modelId: string, params: Row): Promise<{ status: number; body: Row }> {
  const m = BY_ID.get(modelId);
  if (!m) return { status: 400, body: { error: "unknown_model" } };
  const [v, err] = m.parse ? m.parse(params ?? {}) : validate(m, params ?? {});
  if (err) return { status: 400, body: { error: err } };
  if (m.probe) {
    const sec = await videoSeconds(v[m.probe.key]);
    if (sec === null) return { status: 400, body: { error: "video_unreadable" } };
    if (sec < m.probe.min - 0.05) return { status: 400, body: { error: "video_too_short", min: m.probe.min } };
    if (sec > m.probe.max + 0.05) return { status: 400, body: { error: "video_too_long", max: m.probe.max } };
    v.duration = Math.max(1, Math.ceil(sec - 0.05));
  }
  const cost = costOf(m, v);
  if (blockedText(v)) return { status: 400, body: { error: "blocked_content" } };
  if (await overBudget(user, cost)) return { status: 503, body: { error: "budget_reached" } };
  const running = await runningCount(user);
  const cap = await concurrencyCap(user);
  if (running >= cap) return { status: 429, body: { error: "too_many_running", running, cap } };

  const stored: Row = {};
  for (const [k, val] of Object.entries(v)) stored[k] = typeof val === "string" && val.startsWith("data:") ? "(업로드)" : val;
  const [job] = await db("/rest/v1/studio_jobs", {
    method: "POST", prefer: "return=representation",
    body: { user_id: user, kind: m.kind, model: m.id, input: stored, cost, status: "IN_QUEUE" },
  });
  let balance: number;
  try { balance = await rpc("studio_spend", { p_user: user, p_amount: cost, p_ref: job.id }); } catch (e) {
    // 차감 자체가 실패하면 빈 작업을 지워 동시 실행 칸을 막지 않게 한다
    await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "DELETE" }).catch(() => {});
    throw e;
  }
  if (balance < 0) {
    await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "DELETE" });
    return { status: 402, body: { error: "insufficient_credits", cost } };
  }

  try {
    return await submitToFal(m, v, job, balance);
  } catch (e) {
    // 차감 뒤 예기치 못한 오류: 작업을 실패로 닫고 크레딧을 돌려준다
    console.error("createJob error after spend", e instanceof Error ? e.message : e);
    await db("/rest/v1/studio_jobs?id=eq." + job.id, { method: "PATCH", body: { status: "FAILED", error: "unavailable" } }).catch(() => {});
    const refunded = await rpc("studio_refund_job", { p_job: job.id }).catch(() => null);
    return { status: 503, body: { error: "unavailable", balance: refunded } };
  }
}

async function submitToFal(m: Model, v: Row, job: Row, balance: number): Promise<{ status: number; body: Row }> {
  const endpoint = v.image && m.endpointWithImage ? m.endpointWithImage : m.endpoint;
  const hook = env("SUPABASE_URL") + "/functions/v1/studio?webhook=fal&token=" + await webhookSecret();
  let data: Row = {}, ok = false, status = 0;
  try {
    const res = await fetch(FAL_QUEUE + endpoint + "?fal_webhook=" + encodeURIComponent(hook), {
      method: "POST", headers: { Authorization: "Key " + env("FAL_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify(v.image && m.buildWithImage ? m.buildWithImage(v) : m.build(v)), signal: AbortSignal.timeout(30000),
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
  return { status: 200, body: { job: await signedJob(row), balance } };
}

async function jobsStatus(user: string, ids: string[]): Promise<Row[]> {
  ids = ids.filter((x) => UUID_RE.test(x)).slice(0, 20);
  if (!ids.length) return [];
  const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user + "&id=in.(" + ids.join(",") + ")&select=*");
  const out = [];
  for (const j of rows) out.push(await signedJob(j.status === "IN_QUEUE" || j.status === "IN_PROGRESS" ? await refresh(j) : j));
  return out;
}

function catalogPublic() {
  return CATALOG.map(({ id, kind, label, desc, price, fields, endpointWithImage, mode, probe, hidden }) => {
    const rates = price.by ? Object.values(price.table ?? {}) : [price.base ?? 0];
    return { id, kind, label, desc, price, fields, acceptsImage: !!endpointWithImage, mode, probe, hidden,
      credits: Math.min(...rates), perSecond: price.unit === "second" };   // credits/perSecond: 예전 화면 호환
  });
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

// ── AI 에이전트 연동: REST API(/api/v1, GPT Actions·스크립트) + MCP(/mcp, Claude·ChatGPT). 인증은 API 키(vs_...)
const API_VERSION = "1.1.0";
const KEY_RE = /^vs_[0-9a-f]{40}$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function userFromKey(key: string): Promise<User | null> {
  if (!KEY_RE.test(key)) return null;
  const rows = await db("/rest/v1/studio_api_keys?key_hash=eq." + await sha256(key) + "&revoked_at=is.null&select=id,user_id");
  if (!rows?.length) return null;
  db("/rest/v1/studio_api_keys?id=eq." + rows[0].id, { method: "PATCH", body: { last_used_at: new Date().toISOString() } }).catch(() => {});
  return { id: rows[0].user_id, email: "" };
}
// 헤더(Authorization: Bearer / X-API-Key) 또는 MCP 주소 끝의 키
function keyFrom(req: Request, pathKey = ""): string {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(vs_\S+)$/i);   // 앱이 자기 토큰을 보내도 주소의 키를 쓴다
  return m?.[1] ?? req.headers.get("x-api-key") ?? pathKey;
}

// 작업이 끝날 때까지 최대 maxSec초 기다린다 (fal 상태를 직접 다시 확인)
async function waitJob(user: string, id: string, maxSec: number): Promise<Row | null> {
  const end = Date.now() + Math.min(55, Math.max(0, maxSec)) * 1000;
  let [j] = await jobsStatus(user, [id]);
  while (j && (j.status === "IN_QUEUE" || j.status === "IN_PROGRESS") && Date.now() + 3000 < end) {
    await sleep(3000);
    [j] = await jobsStatus(user, [id]);
  }
  return j ?? null;
}
function jobView(j: Row): Row {
  const done = j.status === "COMPLETED";
  return { id: j.id, model: j.model, kind: j.kind, status: j.status, cost: j.cost, refunded: !!j.refunded,
    output_url: done ? j.output?.url ?? null : null, output_type: done ? j.output?.type ?? null : null,
    error: j.error ?? null, created_at: j.created_at };
}
function estimate(modelId: string, params: Row): Row {
  const m = BY_ID.get(modelId);
  if (!m) return { error: "unknown_model" };
  const [v, err] = m.parse ? m.parse(params ?? {}) : validate(m, params ?? {});
  if (err && !err.endsWith("_video")) return { error: err };
  if (m.probe) return { model: m.id, credits: null, note: "Billed by the uploaded video's length: " + costLabel(m) };
  return { model: m.id, credits: costOf(m, v), unit_price: costLabel(m) };
}
function costLabel(m: Model): string {
  const p = m.price, u = p.unit === "second" ? " credits/second" : p.unit === "minute" ? " credits/minute" : p.unit === "kchar" ? " credits/1000 chars" : " credits";
  return p.by ? Object.entries(p.table ?? {}).map(([k, r]) => k + ": " + r + u).join(", ") : p.base + u;
}
function modelsForAgents(kind?: string) {
  return CATALOG.filter((m) => !kind || m.kind === kind).map((m) => ({
    id: m.id, kind: m.kind, name: m.label, price: costLabel(m),
    description: m.desc + (m.id === "compose" ? " params: {\"tracks\":[{\"type\":\"video|image|audio\",\"keyframes\":[{\"url\":\"https://...\",\"timestamp\":0,\"duration\":5000}]}]} (exactly one video or image track, times in ms, URLs from your own results or upload_media)" : ""),
    tab: m.mode ?? (m.kind === "video" ? "text-or-image-to-video" : undefined),
    params: m.fields.map((f) => ({ key: f.key, type: f.type === "image" || f.type === "video" ? f.type + "_url" : f.type,
      required: !!f.required, label: f.label, options: f.options, default: f.default, max_length: f.type === "text" ? f.max : undefined })),
  }));
}
async function creditsOf(user: string): Promise<number> {
  return (await db("/rest/v1/studio_profiles?user_id=eq." + user + "&select=credits"))[0]?.credits ?? 0;
}

// 외부 파일을 우리 Storage로 올린다 (영상 도구 입력용). data: URL 또는 공개 https 주소
const UPLOAD_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "audio/mpeg": "mp3", "audio/wav": "wav" };
const uploadsPerMin = new Map<string, { start: number; count: number }>();
async function uploadMedia(user: string, src: string): Promise<Row> {
  const now = Date.now(), u = uploadsPerMin.get(user);
  if (!u || now - u.start >= 60000) uploadsPerMin.set(user, { start: now, count: 1 });
  else if (++u.count > 30) return { error: "rate_limited" };   // 저장 공간 남용 방지: 1분에 30개 (강의 슬라이드 묶음 업로드 고려)
  let bytes: Uint8Array<ArrayBuffer>, ctype = "";
  const m = typeof src === "string" ? src.match(/^data:([\w/+.-]+);base64,(.*)$/s) : null;
  if (m) {
    ctype = m[1];
    try { bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)); } catch { return { error: "invalid_data" }; }
  } else {
    if (typeof src !== "string" || !publicHttps(src)) return { error: "invalid_url" };
    try {
      const res = await fetchPublic(src, 30000);
      if (!res?.ok) { await res?.body?.cancel().catch(() => {}); return { error: "fetch_failed" }; }
      ctype = (res.headers.get("content-type") ?? "").split(";")[0].trim();
      if (!UPLOAD_TYPES[ctype]) {   // 서버가 형식을 안 알려 주면 확장자로 판단
        const ext = new URL(src).pathname.toLowerCase().match(/\.(png|jpe?g|webp|mp4|mov|webm|mp3|wav)$/)?.[1];
        const byExt: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav" };
        if (ext) ctype = byExt[ext];
      }
      const got = await readCapped(res, UPLOAD_MAX);
      if (!got) return { error: "too_large" };
      bytes = got;
    } catch { return { error: "fetch_failed" }; }
  }
  const ext = UPLOAD_TYPES[ctype];
  if (!ext) return { error: "unsupported_type", allowed: Object.keys(UPLOAD_TYPES) };
  if (bytes.length > UPLOAD_MAX) return { error: "too_large" };
  const path = "uploads/" + user + "/" + crypto.randomUUID() + "." + ext;
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (privateMedia()) {
    const pu = await fetch(env("SUPABASE_URL") + "/storage/v1/object/" + PRIV_BUCKET + "/" + path, {
      method: "POST", headers: { Authorization: "Bearer " + key, apikey: key, "Content-Type": ctype }, body: bytes, signal: AbortSignal.timeout(60000),
    });
    if (!pu.ok) return { error: "storage_failed" };
    const su = await signPath(path, 6 * 3600);   // 모델 입력·화면 미리보기용, 6시간 뒤 만료
    if (!su) return { error: "storage_failed" };
    return { url: su, path, type: ctype, bytes: bytes.length };
  }
  const up = await fetch(env("SUPABASE_URL") + "/storage/v1/object/studio-outputs/" + path, {
    method: "POST", headers: { Authorization: "Bearer " + key, apikey: key, "Content-Type": ctype }, body: bytes, signal: AbortSignal.timeout(60000),
  });
  if (!up.ok) return { error: "storage_failed" };
  return { url: env("SUPABASE_URL") + "/storage/v1/object/public/studio-outputs/" + path, type: ctype, bytes: bytes.length };
}
const UPLOAD_MAX = 50 * 1024 * 1024;

// ── REST API
function apiJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type, x-api-key", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
const API_ERRORS: Record<string, string> = {
  unauthorized: "Send your Rhema API key as 'Authorization: Bearer vs_...'. Create one in the studio under AI 연결 / Connect AI.",
  insufficient_credits: "Not enough credits. Top up in the studio (Credits page).",
  too_many_running: "Too many jobs running at once. Wait for one to finish.",
  rate_limited: "Too many requests. Slow down.", not_configured: "Generation is not enabled on this server yet.",
  unknown_model: "Unknown model. Call GET /models.", video_unreadable: "Could not read the video length. Use a public MP4/MOV URL.",
  blocked_content: "The prompt contains prohibited content.", budget_reached: "Monthly free-usage limit reached.",
};
// MCP 오류로 내보내도 되는 코드. 그 밖의 메시지(DB 응답 등)는 서버 로그에만 남기고 "unavailable"로 바꾼다
const MCP_SAFE_ERRORS = new Set([...Object.keys(API_ERRORS), "insufficient_credits", "rate_limited", "not_configured", "invalid_id",
  "not_found", "unknown_tool", "plan_failed", "missing_topic", "blocked_content", "budget_reached", "too_many_running", "invalid_tracks",
  "video_unreadable", "video_too_short", "video_too_long", "unsupported_type", "too_large", "fetch_failed", "invalid_url", "storage_failed",
  "invalid_request", "provider_error", "generation_failed", "invalid_data", "unavailable"]);
export function mcpErrorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const code = (m.match(/^[a-z_]+/) ?? [""])[0];
  if (MCP_SAFE_ERRORS.has(code) && (m.length === code.length || m[code.length] === ":")) return m;
  console.error("mcp tool error", m);
  return "unavailable";
}
const apiErr = (code: string, status: number, extra: Row = {}) => apiJson({ error: code, message: API_ERRORS[code] ?? code, ...extra }, status);

async function handleApi(req: Request, sub: string): Promise<Response> {
  if (req.method === "OPTIONS") return apiJson({ ok: true });
  if (sub === "/openapi.json" || sub === "/api/v1/openapi.json") return apiJson(openApiSpec());
  const user = await userFromKey(keyFrom(req));
  if (!user) return apiErr("unauthorized", 401);
  if (!underLimit(user.id)) return apiErr("rate_limited", 429);
  const url = new URL(req.url);
  const route = sub.replace(/^\/api\/v1/, "") || "/";
  let b: Row = {};
  if (req.method === "POST") {
    const text = await req.text();
    if (text.length > MAX_MEDIA_BYTES * 1.4 + 50000) return apiErr("payload_too_large", 413);
    try { b = text ? JSON.parse(text) : {}; } catch { return apiErr("invalid_json", 400); }
    if (!b || typeof b !== "object" || Array.isArray(b)) return apiErr("invalid_json", 400);
  }
  const wait = (x: unknown) => Math.min(55, Math.max(0, Number(x) || 0));
  if (req.method === "GET" && route === "/models") return apiJson({ models: modelsForAgents(url.searchParams.get("kind") ?? undefined) });
  if (req.method === "GET" && route === "/credits") return apiJson({ credits: await creditsOf(user.id) });
  if (req.method === "POST" && route === "/estimate") {
    const e = estimate(String(b.model ?? ""), (b.params ?? {}) as Row);
    return e.error ? apiErr(String(e.error), 400) : apiJson(e);
  }
  if (req.method === "POST" && route === "/uploads") {
    const r = await uploadMedia(user.id, String(b.url ?? b.data ?? ""));
    return r.error ? apiErr(String(r.error), 400, r) : apiJson(r);
  }
  if (req.method === "POST" && route === "/generate") {
    if (!env("FAL_KEY")) return apiErr("not_configured", 503);
    const r = await createJob(user.id, String(b.model ?? ""), (b.params ?? {}) as Row);
    if (r.status !== 200) return apiErr(String(r.body.error), r.status, r.body);
    const w = wait(b.wait);
    const j = w ? await waitJob(user.id, r.body.job.id, w) : r.body.job;
    return apiJson({ job: jobView(j ?? r.body.job), balance: r.body.balance });
  }
  if (req.method === "GET" && route === "/jobs") {
    const n = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 10));
    const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user.id + "&deleted_at=is.null&order=created_at.desc&limit=" + n + "&select=" + PUBLIC_JOB);
    return apiJson({ jobs: rows.map(jobView) });
  }
  const jm = route.match(/^\/jobs\/([0-9a-f-]{36})$/);
  if (req.method === "GET" && jm) {
    const j = await waitJob(user.id, jm[1], wait(url.searchParams.get("wait")));
    return j ? apiJson({ job: jobView(j) }) : apiErr("not_found", 404);
  }
  return apiErr("not_found", 404);
}

function openApiSpec(): Row {
  const ids = CATALOG.map((m) => m.id);
  const job = { type: "object", properties: {
    id: { type: "string" }, model: { type: "string" }, kind: { type: "string" },
    status: { type: "string", enum: ["IN_QUEUE", "IN_PROGRESS", "COMPLETED", "FAILED"] }, cost: { type: "integer" },
    refunded: { type: "boolean" }, output_url: { type: ["string", "null"] }, output_type: { type: ["string", "null"] },
    error: { type: ["string", "null"] }, created_at: { type: "string" } } };
  const genBody = { type: "object", required: ["model", "params"], properties: {
    model: { type: "string", enum: ids, description: "Model id. Call listModels to see each model's params and price." },
    params: { type: "object", additionalProperties: true, description: "Inputs keyed by the model's param keys, e.g. {\"prompt\":\"...\",\"aspect\":\"9:16\",\"duration\":5}. Image/video inputs are public https URLs." },
    wait: { type: "integer", minimum: 0, maximum: 55, description: "Seconds to wait for the result before returning (images usually finish in ~10s)." } } };
  const ok = (schema: Row, d = "OK") => ({ "200": { description: d, content: { "application/json": { schema } } } });
  return {
    openapi: "3.1.0",
    info: { title: "Rhema API", version: API_VERSION,
      description: "Create AI images, videos, voice and music with Rhema credits. Credits are charged when a job starts and refunded automatically if it fails." },
    servers: [{ url: env("SUPABASE_URL") + "/functions/v1/studio/api/v1" }],
    components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "Rhema API key (vs_...)" } }, schemas: { Job: job } },
    security: [{ apiKey: [] }],
    paths: {
      "/models": { get: { operationId: "listModels", summary: "List models with prices and input params",
        parameters: [{ name: "kind", in: "query", required: false, schema: { type: "string", enum: ["image", "video", "audio", "tool"] } }],
        responses: ok({ type: "object", properties: { models: { type: "array", items: { type: "object" } } } }) } },
      "/credits": { get: { operationId: "getCredits", summary: "Get the credit balance", responses: ok({ type: "object", properties: { credits: { type: "integer" } } }) } },
      "/estimate": { post: { operationId: "estimateCost", summary: "Estimate credits for a request without charging",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["model"], properties: { model: { type: "string", enum: ids }, params: { type: "object", additionalProperties: true } } } } } },
        responses: ok({ type: "object", properties: { credits: { type: ["integer", "null"] }, unit_price: { type: "string" } } }) } },
      "/generate": { post: { operationId: "generate", summary: "Start a generation (optionally wait for the result)",
        requestBody: { required: true, content: { "application/json": { schema: genBody } } },
        responses: ok({ type: "object", properties: { job: { $ref: "#/components/schemas/Job" }, balance: { type: "integer" } } }) } },
      "/jobs": { get: { operationId: "listJobs", summary: "List recent jobs",
        parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 50 } }],
        responses: ok({ type: "object", properties: { jobs: { type: "array", items: { $ref: "#/components/schemas/Job" } } } }) } },
      "/jobs/{id}": { get: { operationId: "getJob", summary: "Get a job; set wait to block until it finishes",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "wait", in: "query", required: false, schema: { type: "integer", minimum: 0, maximum: 55 } }],
        responses: ok({ type: "object", properties: { job: { $ref: "#/components/schemas/Job" } } }) } },
      "/uploads": { post: { operationId: "uploadMedia", summary: "Copy an image/video/audio (public URL or data URL) into studio storage and get a URL to use as input",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { url: { type: "string" }, data: { type: "string", description: "data:<type>;base64,..." } } } } } },
        responses: ok({ type: "object", properties: { url: { type: "string" } } }) } },
    },
  };
}

// 만화 화풍 (화면의 STYLE_P와 같은 문구)
const COMIC_STYLE: Record<string, string> = {
  webtoon: "Korean webtoon style, clean line art, flat soft colors, expressive faces",
  manga: "black and white manga style, screentone shading, dynamic panel composition",
  cartoon: "cute simple cartoon style, thick outlines, bright flat colors",
  manhwa: "cinematic Korean manhwa style, bold clean linework, soft cel shading, teal and amber color grade, dramatic rim light",
  animefilm: "cinematic anime film still, painterly yet crisp, volumetric light, glowing dust particles, highly detailed backgrounds",
};
// ── MCP (Streamable HTTP, JSON 응답)
const RO = { readOnlyHint: true, openWorldHint: false };
const MCP_TOOLS = [
  { name: "list_models", title: "List models", annotations: RO,
    description: "List Rhema models (image, video, audio, tool) with credit prices and the params each one accepts. Call this first to choose a model.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["image", "video", "audio", "tool"] } } } },
  { name: "get_credits", title: "Credit balance", annotations: RO, description: "Get the user's current credit balance.", inputSchema: { type: "object", properties: {} } },
  { name: "estimate_cost", title: "Estimate cost", annotations: RO, description: "Estimate how many credits a generation will cost. Nothing is charged.",
    inputSchema: { type: "object", required: ["model"], properties: { model: { type: "string" }, params: { type: "object" } } } },
  { name: "generate", title: "Generate", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description: "Create an image, video, voice or music. Spends credits (refunded automatically on failure). " +
      "Pass params keyed by the model's param keys from list_models; image/video inputs are public https URLs. " +
      "By default waits up to 45 seconds and returns the result URL; long videos may still be running, then call get_job with wait_seconds.",
    inputSchema: { type: "object", required: ["model", "params"], properties: {
      model: { type: "string", description: "Model id, e.g. flux-schnell, seedream, seedance-fast, kling, tts, remove-bg" },
      params: { type: "object", description: "e.g. {\"prompt\":\"a cat in Seoul at night\",\"aspect\":\"9:16\",\"duration\":5}" },
      wait_seconds: { type: "integer", minimum: 0, maximum: 55, default: 45 } } } },
  { name: "get_job", title: "Get job", annotations: RO, description: "Get a job's status and, when COMPLETED, its output URL. Set wait_seconds to wait for it to finish.",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" }, wait_seconds: { type: "integer", minimum: 0, maximum: 55, default: 30 } } } },
  { name: "list_jobs", title: "Recent jobs", annotations: RO, description: "List the user's recent jobs with output URLs.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 50 } } } },
  { name: "plan_story", title: "Plan a story", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description: "Write a storyboard with AI for a comic, short video, drama or lecture: a title and scenes, each with an English visual prompt, " +
      "on-screen text and a spoken or speech-bubble line. Costs 1 credit. Use the visual prompts with generate.",
    inputSchema: { type: "object", required: ["kind", "topic"], properties: {
      kind: { type: "string", enum: ["comic", "shorts", "drama", "lecture"] }, topic: { type: "string", description: "What the story is about, in any language" },
      scenes: { type: "integer", minimum: 2, maximum: 12, default: 4 }, lang: { type: "string", enum: ["ko", "en", "ja"], default: "en", description: "Language of the lines and text" },
      style: { type: "string", description: "Visual style, e.g. 'warm watercolor'" }, character: { type: "string", description: "Main character's look, kept the same in every scene" } } } },
  { name: "make_comic", title: "Make a comic", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description: "Make a short comic in one call: AI writes the story, then draws every panel in the same style with the same main character. " +
      "Returns panel image URLs in reading order with each panel's line for the speech bubble. Costs about 1 credit plus 4 per panel (17 for 4 panels).",
    inputSchema: { type: "object", required: ["topic"], properties: {
      topic: { type: "string" }, panels: { type: "integer", enum: [1, 2, 4, 6], default: 4 },
      style: { type: "string", enum: Object.keys(COMIC_STYLE), default: "webtoon" },
      character: { type: "string", description: "Main character's look, e.g. 'a woman in her 20s with a short bob and a yellow hoodie'" },
      lang: { type: "string", enum: ["ko", "en", "ja"], default: "en" } } } },
  { name: "upload_media", title: "Upload media", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description: "Copy an image, video or audio from a public URL into studio storage and return a stable URL to use as a model input (e.g. for video edit, motion, dubbing).",
    inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string" } } } },
];
function summary(j: Row): string {
  if (j.status === "COMPLETED") return "Done (" + j.cost + " credits). " + (j.output_type ?? "file") + ": " + j.output_url;
  if (j.status === "FAILED") return "Failed: " + (j.error ?? "error") + (j.refunded ? " (credits refunded)" : "");
  return "Still " + j.status + ". Call get_job with id " + j.id + " and wait_seconds to get the result.";
}
// 만화 한 번에: 기획 → 칸마다 같은 화풍·주인공으로 그림. 동시 실행 한도에 걸리면 앞 칸이 끝나길 기다렸다가 이어서 낸다
async function makeComic(user: string, a: Row): Promise<[string, Row]> {
  const n = [1, 2, 4, 6].includes(Number(a.panels)) ? Number(a.panels) : 4;
  const styleKey = COMIC_STYLE[String(a.style)] ? String(a.style) : "webtoon";
  const look = clip(a.character, 600);
  const need = PLAN_COST + n * costOf(BY_ID.get("seedream")!, { aspect: "1:1" });
  const have = await creditsOf(user);
  if (have < need) throw new Error("insufficient_credits: this comic needs about " + need + " credits, you have " + have);
  const started = Date.now();   // 함수 실행 한도(150초) 안에 끝나게 기획 시간까지 함께 센다
  const [st, body] = await makePlan(user, { kind: "comic", topic: a.topic, scenes: n, lang: a.lang ?? "en", style: COMIC_STYLE[styleKey], character: look });
  if (st !== 200) throw new Error(String(body.error));
  const scenes = (body.plan.scenes as Row[]).slice(0, n);
  const who = look ? " Main character: " + look + "." : "";
  const ids: (string | null)[] = [], errors: string[] = [];
  let wi = 0;   // 동시 실행 한도에 걸리면 앞서 낸 칸부터 차례로 끝나길 기다린다
  for (const sc of scenes) {
    let id: string | null = null;
    while (Date.now() - started < 80000) {
      const r = await createJob(user, "seedream", { prompt: sc.visual + "." + who + " " + COMIC_STYLE[styleKey] + ". Comic panel, no text, no speech bubbles, no letters.", aspect: "1:1" });
      if (r.status === 200) { id = r.body.job.id; break; }
      if (r.body.error !== "too_many_running") { errors.push(String(r.body.error)); break; }
      while (wi < ids.length && !ids[wi]) wi++;
      if (wi < ids.length) await waitJob(user, ids[wi++]!, 20); else await new Promise((res) => setTimeout(res, 3000));
    }
    ids.push(id);
    if (errors.length) break;
  }
  const left = Math.max(0, Math.floor((95000 - (Date.now() - started)) / 1000));
  const jobs = await Promise.all(ids.map((id) => id ? waitJob(user, id, Math.min(55, left)) : Promise.resolve(null)));
  const panels = scenes.map((sc, i) => {
    const j = jobs[i] ? jobView(jobs[i]!) : null;
    return { panel: i + 1, line: sc.line, caption: sc.text, status: j ? j.status : "NOT_STARTED", image_url: j?.output_url ?? null, job_id: j?.id ?? null };
  });
  const done = panels.filter((x) => x.image_url).length;
  const text = "Comic \"" + body.plan.title + "\": " + done + "/" + n + " panels ready." +
    (done < n ? " Call get_job with each job_id that is not COMPLETED." : "") + (errors.length ? " Stopped: " + errors[0] + "." : "") +
    " Show the panels in order and put each line in a speech bubble.";
  return [text, { title: body.plan.title, style: styleKey, panels, balance: await creditsOf(user) }];
}
async function mcpCall(user: string, name: string, a: Row): Promise<[string, Row]> {
  if (name === "list_models") return ["", { models: modelsForAgents(a.kind ? String(a.kind) : undefined) }];
  if (name === "get_credits") return ["", { credits: await creditsOf(user) }];
  if (name === "estimate_cost") {
    const e = estimate(String(a.model ?? ""), (a.params ?? {}) as Row);
    if (e.error) throw new Error(String(e.error));
    return ["", e];
  }
  if (name === "generate") {
    if (!underLimit(user)) throw new Error("rate_limited");
    if (!env("FAL_KEY")) throw new Error("not_configured");
    const r = await createJob(user, String(a.model ?? ""), (a.params ?? {}) as Row);
    if (r.status !== 200) throw new Error(String(r.body.error) + (API_ERRORS[r.body.error] ? ": " + API_ERRORS[r.body.error] : ""));
    const w = a.wait_seconds === undefined ? 45 : Number(a.wait_seconds) || 0;
    const j = jobView((w ? await waitJob(user, r.body.job.id, w) : null) ?? r.body.job);
    return [summary(j), { job: j, balance: r.body.balance }];
  }
  if (name === "get_job") {
    if (!UUID_RE.test(String(a.id ?? ""))) throw new Error("invalid_id");
    const j0 = await waitJob(user, String(a.id), a.wait_seconds === undefined ? 30 : Number(a.wait_seconds) || 0);
    if (!j0) throw new Error("not_found");
    const j = jobView(j0);
    return [summary(j), { job: j }];
  }
  if (name === "list_jobs") {
    const n = Math.min(50, Math.max(1, Number(a.limit) || 10));
    const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user + "&deleted_at=is.null&order=created_at.desc&limit=" + n + "&select=" + PUBLIC_JOB);
    return ["", { jobs: rows.map(jobView) }];
  }
  if (name === "plan_story" || name === "make_comic") {
    if (!underLimit(user)) throw new Error("rate_limited");
    if (!env("FAL_KEY")) throw new Error("not_configured");
    if (name === "make_comic") return await makeComic(user, a);
    const [st, body] = await makePlan(user, a);
    if (st !== 200) throw new Error(String(body.error) + (body.error === "insufficient_credits" ? ": " + API_ERRORS.insufficient_credits : ""));
    return ["Plan ready (" + body.cost + " credit). Use each scene's visual as a generate prompt.", body];
  }
  if (name === "upload_media") {
    const r = await uploadMedia(user, String(a.url ?? ""));
    if (r.error) throw new Error(String(r.error));
    return ["Uploaded: " + r.url, r];
  }
  throw new Error("unknown_tool");
}
async function handleMcp(req: Request, pathKey: string): Promise<Response> {
  const origin = req.headers.get("origin");
  const o = origin && SITE_ORIGINS.has(origin) ? origin : "*";
  if (req.method === "OPTIONS") return json(o, { ok: true });
  if (req.method !== "POST") return json(o, { error: "method_not_allowed" }, 405, { Allow: "POST" });
  const user = await userFromKey(keyFrom(req, pathKey));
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
      serverInfo: { name: "rhema", title: "Rhema", version: API_VERSION },
      instructions: "Rhema makes AI images, videos, voice and music and charges the user's credits. " +
        "For a comic use make_comic; for a short, drama or lecture, plan_story writes the scenes. " +
        "Otherwise use list_models to pick a model and its params, estimate_cost for anything expensive (video), then generate. " +
        "generate waits for the result and returns an output URL; show that URL to the user. Ask before spending more than ~100 credits." });
  }
  if (typeof msg?.method === "string" && msg.method.startsWith("notifications/")) return new Response(null, { status: 202, headers: { "Access-Control-Allow-Origin": o } });
  if (msg?.method === "ping") return reply({});
  if (!user) return fail(-32001, "Unauthorized: use the connection URL with your key, or send Authorization: Bearer <Rhema API key>", 401);
  if (msg?.method === "tools/list") return reply({ tools: MCP_TOOLS });
  if (msg?.method === "tools/call") {
    try {
      const [text, out] = await mcpCall(user.id, String(msg.params?.name ?? ""), (msg.params?.arguments ?? {}) as Row);
      return reply({ content: [{ type: "text", text: (text ? text + "\n\n" : "") + JSON.stringify(out, null, 2) }], structuredContent: out });
    } catch (e) {
      return reply({ content: [{ type: "text", text: "Error: " + mcpErrorText(e) }], isError: true });
    }
  }
  return fail(-32601, "Method not found");
}

// ── 솔루션 메이커: AI 기획 (대본·장면 나누기). fal의 OpenRouter 라우터로 LLM을 부른다. 성공했을 때만 1크레딧
const PLAN_COST = 1;
const PLAN_MODEL = "google/gemini-2.5-flash";
const PLAN_GUIDE: Record<string, string> = {
  drama: "A short live-action style AI drama episode with a clear beginning, twist and ending. 'line' is one short spoken line of dialogue (or narration) for that shot, max 80 characters. 'text' is empty.",
  comic: "A comic strip with a setup and a punchline in the last panel. 'line' is the speech-bubble text, max 40 characters. 'text' is empty. In 'visual', state the art style and the character's pose and expression.",
  shorts: "A vertical short-form video (YouTube Shorts / Reels). Scene 1 must be a strong visual hook. 'line' is one voice-over narration sentence, max 70 characters. 'text' is empty.",
  lecture: "A short explainer lecture as slides. 'text' is the slide: a title on the first line, then 2-3 short bullet lines (max 28 characters each), separated by \\n. 'line' is what the teacher says on that slide, 2-3 sentences, max 220 characters. 'visual' is a clean illustrative background picture for the slide, no text, no letters.",
};
const LANG_NAME: Record<string, string> = { ko: "Korean", en: "English", ja: "Japanese" };
const clip = (x: unknown, n: number) => String(x ?? "").trim().slice(0, n);
function parsePlan(out: string, n: number): Row | null {
  const a = out.indexOf("{"), b = out.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let d: Row;
  try { d = JSON.parse(out.slice(a, b + 1)); } catch { return null; }
  if (!Array.isArray(d?.scenes)) return null;
  const scenes = d.scenes.slice(0, n).map((x: Row) => ({ visual: clip(x?.visual, 1500), text: clip(x?.text, 300), line: clip(x?.line, 400) }))
    .filter((x: Row) => x.visual);
  return scenes.length ? { title: clip(d.title, 100), music: clip(d.music, 300), scenes } : null;
}
async function makePlan(user: string, b: Row): Promise<[number, Row]> {
  const kind = String(b.kind ?? "");
  if (!PLAN_GUIDE[kind]) return [400, { error: "invalid_request" }];
  const topic = clip(b.topic, 2000);
  if (!topic) return [400, { error: "missing_topic" }];
  if (blockedText({ topic, style: clip(b.style, 300), character: clip(b.character, 600) })) return [400, { error: "blocked_content" }];
  const n = Math.min(12, Math.max(2, Math.round(Number(b.scenes) || 4)));
  const lang = LANG_NAME[String(b.lang)] ?? "Korean";
  if (await creditsOf(user) < PLAN_COST) return [402, { error: "insufficient_credits", cost: PLAN_COST }];
  const system = "You are a storyboard writer for short AI-generated content. Reply with JSON only, no markdown, in this shape: " +
    '{"title":string,"music":string,"scenes":[{"visual":string,"text":string,"line":string}]}. ' +
    "Write exactly " + n + " scenes. 'visual' is a vivid English prompt for an image/video model: subject, action, setting, camera, lighting. " +
    "Never ask for written text, captions or letters inside the picture. Describe a recurring character with the same words in every scene. " +
    "'line', 'text' and 'title' are written in " + lang + ". 'music' is a short English prompt for background music. " +
    "Keep everything safe for all ages: no sexual content, no real people, no violence against real groups. " + PLAN_GUIDE[kind];
  const prompt = "Topic: " + topic + (b.style ? "\nVisual style: " + clip(b.style, 300) : "") + (b.character ? "\nMain character: " + clip(b.character, 600) : "");
  let out = "";
  try {
    const res = await fetch("https://fal.run/openrouter/router", {
      method: "POST", headers: { Authorization: "Key " + env("FAL_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ model: PLAN_MODEL, system_prompt: system, prompt, temperature: 0.8, max_tokens: 3000 }), signal: AbortSignal.timeout(50000),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok) out = String(d?.output ?? "");
    else console.error("plan failed", res.status, JSON.stringify(d).slice(0, 300));
  } catch (e) { console.error("plan error", e instanceof Error ? e.message : e); }
  const plan = parsePlan(out, n);
  if (!plan) return [502, { error: "plan_failed" }];
  const balance = await rpc("studio_spend", { p_user: user, p_amount: PLAN_COST, p_ref: "plan:" + crypto.randomUUID() });
  if (balance < 0) return [402, { error: "insufficient_credits", cost: PLAN_COST }];
  return [200, { plan, balance, cost: PLAN_COST }];
}

// ── 관리자
async function isAdmin(u: User): Promise<boolean> {
  if (!u.email || !u.emailConfirmed) return false;
  const rows = await db("/rest/v1/studio_admins?email=eq." + encodeURIComponent(u.email.toLowerCase()) + "&select=email");
  return rows.length > 0;
}
async function handleAdmin(u: User, b: Row): Promise<[number, Row]> {
  if (!(await isAdmin(u))) return [403, { error: "forbidden" }];
  if (b.action === "admin-owner-funnel") {   // 대표 콘솔: 관리자이면서 대표 ID일 때만 집계(개인정보 없음)
    const ownerId = env("STUDIO_OWNER_USER_ID").trim();
    if (!ownerId || u.id !== ownerId) return [403, { error: "forbidden" }];
    const days = [1, 7, 30].includes(b.days) ? b.days : 7;
    return [200, { funnel: await rpc("studio_owner_funnel", { p_days: days }) }];
  }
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
    const sub = (url.pathname.match(/\/studio(\/.*)?$/)?.[1] ?? "").replace(/\/+$/, "");
    const mk = sub.match(/^\/mcp(?:\/(vs_[0-9a-f]{40}))?$/);
    if (url.searchParams.has("mcp") || mk) return await handleMcp(req, mk?.[1] ?? "");
    if (sub.startsWith("/api/") || sub === "/openapi.json") return await handleApi(req, sub);
  } catch (e) {
    console.error("studio hook/mcp error", e instanceof Error ? e.message : e);
    return json("*", { error: "unavailable" }, 503);
  }

  const origin = req.headers.get("origin") ?? "";
  if (!SITE_ORIGINS.has(origin)) return json("null", { error: "origin_not_allowed" }, 403);
  if (req.method === "OPTIONS") return json(origin, { ok: true });
  // captchaSiteKey: Cloudflare Turnstile 사이트 키(공개값). 비밀 키는 Supabase Auth 설정에만 넣는다
  if (req.method === "GET" && url.searchParams.has("share")) {
    const sid = url.searchParams.get("share") ?? "";
    if (!/^[A-Za-z0-9]{10}$/.test(sid)) return json(origin, { ok: false }, 404);
    const rows = await db("/rest/v1/studio_jobs?share_id=eq." + sid + "&shared_at=not.is.null&deleted_at=is.null&status=eq.COMPLETED&select=output&limit=1").catch(() => []);
    const o = rows[0]?.output;
    const u = o?.path ? await signPath(String(o.path), SHARE_SIGN_SEC) : null;
    return u ? json(origin, { ok: true, url: u }) : json(origin, { ok: false }, 404);
  }
  if (req.method === "GET") return json(origin, { configured: Boolean(env("FAL_KEY")), captchaSiteKey: env("TURNSTILE_SITE_KEY") || null, models: catalogPublic() });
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
      const live = await db("/rest/v1/studio_api_keys?user_id=eq." + user.id + "&revoked_at=is.null&select=id");
      if ((live?.length ?? 0) >= 10) return json(origin, { error: "too_many_keys" }, 400);   // 키 남발 방지: 살아 있는 키 10개까지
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

    if (b.action === "upload") {   // 솔루션 메이커가 브라우저에서 그린 슬라이드·만화 페이지를 저장소에 올린다 (data: URL만)
      const d = String(b.data ?? "");
      if (!/^data:(image\/(png|jpeg|webp)|audio\/(mpeg|wav));base64,/.test(d)) return json(origin, { error: "invalid_request" }, 400);
      const r = await uploadMedia(user.id, d);
      return json(origin, r, r.error ? (r.error === "rate_limited" ? 429 : 400) : 200);
    }
    if (!env("FAL_KEY") && (b.action === "generate" || b.action === "status" || b.action === "plan")) return json(origin, { error: "not_configured" }, 503);
    if (b.action === "plan") {
      const [st, body] = await makePlan(user.id, b);
      return json(origin, body, st);
    }
    if (b.action === "generate") {
      const r = await createJob(user.id, String(b.model), b.params ?? {});
      return json(origin, r.body, r.status);
    }
    if (b.action === "status") {
      return json(origin, { jobs: await jobsStatus(user.id, Array.isArray(b.ids) ? b.ids.map(String) : []) });
    }
    if (b.action === "media") {
      const ids = (Array.isArray(b.ids) ? b.ids.map(String) : []).filter((x: string) => UUID_RE.test(x)).slice(0, 50);
      if (!ids.length) return json(origin, { urls: {} });
      const rows = await db("/rest/v1/studio_jobs?user_id=eq." + user.id + "&id=in.(" + ids.join(",") + ")&status=eq.COMPLETED&select=id,user_id,output,provider_output_url");
      const urls: Record<string, string> = {};
      for (const j of rows) {
        let o = j.output;
        if (privateMedia() && o?.error === "storage_failed" && isFalMedia(j.provider_output_url)) {
          const again = await persistPrivate(user.id, j.id, { url: j.provider_output_url, type: String(o.type ?? "video") });
          if (again.path) { await db("/rest/v1/studio_jobs?id=eq." + j.id + "&user_id=eq." + user.id, { method: "PATCH", body: { output: again } }); o = again; }
        }
        if (o?.path) { const u = await signPath(String(o.path)); if (u) urls[j.id] = u; }
      }
      return json(origin, { urls });
    }
    if (b.action === "delete" || b.action === "restore") {
      if (!UUID_RE.test(String(b.id))) return json(origin, { error: "invalid_request" }, 400);
      const rows = await db("/rest/v1/studio_jobs?id=eq." + b.id + "&user_id=eq." + user.id, {
        method: "PATCH", prefer: "return=representation",
        body: { deleted_at: b.action === "delete" ? new Date().toISOString() : null },
      });
      if (!rows.length) return json(origin, { error: "not_found" }, 404);
      return json(origin, { job: await signedJob(rows[0]) });
    }
    return json(origin, { error: "invalid_request" }, 400);
  } catch (e) {
    console.error("studio error", e instanceof Error ? e.message : e);
    return json(origin, { error: "unavailable" }, 503);
  }
});
