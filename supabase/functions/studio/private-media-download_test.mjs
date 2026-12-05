import { privateMediaDownload } from "./private-media-download.mjs";
import { PRIVATE_MEDIA_BUCKET } from "./private-media-reference.mjs";

const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const id = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
const key = `results/${owner}/${id}.mp4`;
const origin = "https://storage.example.invalid";
const path = `/object/sign/${PRIVATE_MEDIA_BUCKET}/${key}`;
const row = { id, user_id: owner, status: "COMPLETED", deleted_at: null, output: { bucket: PRIVATE_MEDIA_BUCKET, object_key: key } };
let reads, signings;
const check = (condition) => { if (!condition) throw new Error("fixture assertion failed"); };
function fixture(overrides = {}) {
  reads = 0; signings = 0;
  return {
    enabled: true, viewerId: owner, jobId: id, storageOrigin: origin, serviceKey: "synthetic",
    getJob: async (viewer, job) => { reads++; check(viewer === owner && job === id); return row; },
    fetcher: async (url, init) => {
      signings++; check(url === origin + "/storage/v1" + path);
      check(init.method === "POST" && init.redirect === "error");
      check(JSON.parse(init.body).expiresIn === 120);
      return Response.json({ signedURL: path + "?token=simulated" });
    },
    ...overrides,
  };
}

Deno.test("default OFF does not read DB or call storage", async () => {
  const result = await privateMediaDownload(fixture({ enabled: undefined }));
  check(result.status === 404 && reads === 0 && signings === 0);
});

Deno.test("valid owner receives only the intended short-lived URL", async () => {
  const result = await privateMediaDownload(fixture());
  check(result.status === 200 && reads === 1 && signings === 1 &&
    result.body.expiresIn === 120 && result.body.url === origin + "/storage/v1" + path + "?token=simulated");
});

Deno.test("unavailable or nonowner data never reaches the signer", async () => {
  for (const job of [null, { ...row, user_id: id }, { ...row, deleted_at: "2026-12-05" }, { ...row, output: { url: "https://example.invalid/" } }]) {
    const result = await privateMediaDownload(fixture({ getJob: async () => job }));
    check(result.status === 404 && signings === 0);
  }
});

Deno.test("storage errors or unrelated responses never return a public fallback", async () => {
  for (const response of [
    new Response("blocked", { status: 400 }),
    Response.json({ signedURL: "https://example.invalid/" }),
    Response.json({ signedURL: path + "?token=" }),
    Response.json({ signedURL: path + "?token=redacted&token=second" }),
  ]) {
    const result = await privateMediaDownload(fixture({ fetcher: async () => response }));
    check(result.status === 503 && !("url" in result.body));
  }
});
