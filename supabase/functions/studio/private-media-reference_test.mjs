import { ownerMediaReference, PRIVATE_MEDIA_BUCKET } from "./private-media-reference.mjs";

const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const nonowner = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const id = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
const key = `results/${owner}/${id}.mp4`;
const job = {
  id, user_id: owner, deleted_at: null, status: "COMPLETED",
  output: { bucket: PRIVATE_MEDIA_BUCKET, object_key: key },
};

Deno.test("Only the existing completed owner's private result resolves with 120s expiry", () => {
  const result = ownerMediaReference(owner, id, job);
  if (result?.objectKey !== key || result?.bucket !== PRIVATE_MEDIA_BUCKET || result?.expiresIn !== 120)
    throw new Error("owner resolution rejected or incorrect");
});

Deno.test("Private media reference fails closed with incomplete or mismatched fixture", () => {
  const attempts = [
    ["", id, job], [nonowner, id, job], [owner, nonowner, job], [owner, id, null],
    [owner, id, { ...job, deleted_at: "2026-12-05T00:00:00Z" }],
    [owner, id, { ...job, status: "IN_PROGRESS" }],
    [owner, id, { ...job, output: { url: "https://example.invalid/provider" } }],
    [owner, id, { ...job, output: { ...job.output, bucket: "studio-outputs" } }],
    [owner, id, { ...job, output: { ...job.output, object_key: "unassociated.mp4" } }],
    [owner, id, { ...job, output: { ...job.output, object_key: key + ".other" } }],
  ];
  for (const [viewer, jobId, fixture] of attempts) {
    if (ownerMediaReference(viewer, jobId, fixture) !== null) throw new Error("unexpected media reference");
  }
});
