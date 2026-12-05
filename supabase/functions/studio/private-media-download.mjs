import { ownerMediaReference } from "./private-media-reference.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const notFound = () => ({ status: 404, body: { error: "not_found" } });
const unavailable = () => ({ status: 503, body: { error: "private_media_unavailable" } });

/**
 * @param {{
 * enabled: boolean, viewerId: string, jobId: string,
 * getJob: (ownerId: string, jobId: string) => Promise<any>,
 * storageOrigin: string, serviceKey: string, fetcher?: typeof fetch
 * }} options
 */
export async function privateMediaDownload({
  enabled, viewerId, jobId, getJob, storageOrigin, serviceKey, fetcher = fetch,
}) {
  if (enabled !== true) return notFound();
  if (!UUID.test(viewerId) || !UUID.test(jobId)) return notFound();
  try {
    const job = await getJob(viewerId, jobId);
    const media = ownerMediaReference(viewerId, jobId, job);
    if (!media) return notFound();
    const origin = new URL(storageOrigin);
    if (origin.protocol !== "https:" || origin.username || origin.password ||
        origin.pathname !== "/" || origin.search || origin.hash || !serviceKey) return unavailable();
    const expectedPath = `/object/sign/${media.bucket}/${media.objectKey}`;
    const result = await fetcher(origin.origin + "/storage/v1" + expectedPath, {
      method: "POST",
      headers: { Authorization: "Bearer " + serviceKey, apikey: serviceKey, "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: media.expiresIn }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) return unavailable();
    const data = await result.json();
    const raw = data?.signedURL;
    if (typeof raw !== "string" || !raw.startsWith(expectedPath + "?")) return unavailable();
    const signed = new URL(origin.origin + "/storage/v1" + raw);
    if (signed.origin !== origin.origin || signed.pathname !== "/storage/v1" + expectedPath ||
        signed.hash || signed.searchParams.size !== 1 || !signed.searchParams.get("token"))
      return unavailable();
    return { status: 200, body: { url: signed.href, expiresIn: media.expiresIn } };
  } catch { return unavailable(); }
}
