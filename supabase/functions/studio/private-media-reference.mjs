// Staging only: not imported by the live Edge handler. The caller must derive
// viewerId from verified authentication and obtain the row from trusted DB.
export const PRIVATE_MEDIA_BUCKET = "studio-private-media";
export const OWNER_LINK_TTL_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTENSIONS = new Set(["mp4", "webm", "mov", "png", "jpg", "webp", "mp3", "wav", "ogg", "m4a"]);

/** @param {string} viewerId @param {string} requestedJobId @param {any} job */
export function ownerMediaReference(viewerId, requestedJobId, job) {
  if (!UUID.test(viewerId) || !UUID.test(requestedJobId) ||
      !job || job.id !== requestedJobId || job.user_id !== viewerId ||
      job.deleted_at !== null || job.status !== "COMPLETED" ||
      job.output?.bucket !== PRIVATE_MEDIA_BUCKET) return null;
  const prefix = `results/${viewerId}/${requestedJobId}.`;
  const key = job.output.object_key;
  if (typeof key !== "string" || !key.startsWith(prefix) ||
      !EXTENSIONS.has(key.slice(prefix.length))) return null;
  return { bucket: PRIVATE_MEDIA_BUCKET, objectKey: key, expiresIn: OWNER_LINK_TTL_SECONDS };
}
