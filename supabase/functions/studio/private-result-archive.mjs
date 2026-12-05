import { PRIVATE_MEDIA_BUCKET } from "./private-media-reference.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MIME_EXT = {
  "video/mp4":"mp4", "video/webm":"webm", "video/quicktime":"mov",
  "image/png":"png", "image/jpeg":"jpg", "image/webp":"webp",
  "audio/mpeg":"mp3", "audio/wav":"wav", "audio/x-wav":"wav", "audio/ogg":"ogg", "audio/mp4":"m4a",
};
const FAL_REST = "https://rest.fal.ai";
export const PRIVATE_FAL_HEADERS = {
  "X-Fal-Object-Lifecycle-Preference": JSON.stringify({ expiration_duration_seconds: 3600, initial_acl: { default: "forbid", rules: [] } }),
  "X-Fal-Store-IO": "0",
};
const LIMIT = 50 * 1024 * 1024;

/**
 * @param {{
 * userId: string, jobId: string, media: {url: string, type: string},
 * storageOrigin: string, serviceKey: string, falKey: string, readCapped: (r: Response, limit: number) => Promise<Uint8Array|null>,
 * fetcher?: typeof fetch
 * }} options
 */
export async function archivePrivateResult({
  userId, jobId, media, storageOrigin, serviceKey, falKey, readCapped, fetcher = fetch,
}) {
  if (!UUID.test(userId) || !UUID.test(jobId) || !serviceKey || !falKey) return null;
  try {
    const src = new URL(media.url);
    const dest = new URL(storageOrigin);
    if (src.protocol !== "https:" || src.username || src.password || src.port ||
        src.hostname !== "v3b.fal.media" || !/^\/files\/b\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(src.pathname) ||
        src.search || src.hash) return null;
    if (dest.protocol !== "https:" || dest.username || dest.password ||
        dest.pathname !== "/" || dest.search || dest.hash) return null;
    // Confirm the model honored creator-only ACL before obtaining media bytes.
    const falRestHeaders = { Authorization: "Key " + falKey };
    const acl = await fetcher(FAL_REST + "/storage/files/acl?url=" + encodeURIComponent(src.href), {
      headers: falRestHeaders, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!acl.ok) { await acl.body?.cancel().catch(() => {}); return null; }
    const access = await acl.json();
    if (access?.default !== "forbid" || !Array.isArray(access.rules) || access.rules.length) return null;
    const exchange = await fetcher(FAL_REST + "/storage/auth/token?storage_type=fal-cdn-v3", {
      method: "POST", headers: { ...falRestHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ expiration_seconds: 300 }), redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!exchange.ok) { await exchange.body?.cancel().catch(() => {}); return null; }
    const { token } = await exchange.json();
    if (typeof token !== "string" || !token || token === falKey) return null;
    const r = await fetcher(src.href, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(60000),
    });
    const mime = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const ext = Object.hasOwn(MIME_EXT, mime) && mime.startsWith(media.type + "/") ? MIME_EXT[mime] : null;
    if (!r.ok || !ext) { await r.body?.cancel().catch(() => {}); return null; }
    const body = await readCapped(r, LIMIT);
    if (!body?.byteLength || body.byteLength > LIMIT) return null;
    const objectKey = `results/${userId}/${jobId}.${ext}`;
    const put = await fetcher(dest.origin + "/storage/v1/object/" + PRIVATE_MEDIA_BUCKET + "/" + objectKey, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
      headers: {
        Authorization: "Bearer " + serviceKey, apikey: serviceKey, "Content-Type": mime,
        "Cache-Control": "private, no-store", "x-upsert": "true",
      }, body,
    });
    if (!put.ok) { await put.body?.cancel().catch(() => {}); return null; }
    await put.body?.cancel().catch(() => {});
    return { bucket: PRIVATE_MEDIA_BUCKET, object_key: objectKey, type: media.type };
  } catch { return null; }
}

// Provider addresses and signed tokens are deliberately absent from this patch.
export function privateResultPatch(output) {
  return output
    ? { status: "COMPLETED", output, provider_output_url: null }
    : { status: "FAILED", error: "private_archive_failed", output: null, provider_output_url: null };
}
