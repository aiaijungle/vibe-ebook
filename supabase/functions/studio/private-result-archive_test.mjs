import { archivePrivateResult, privateResultPatch } from "./private-result-archive.mjs";

const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const jobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const media = { url: "https://v3b.fal.media/files/b/fixture/mock.png", type: "image" };
const storageOrigin = "https://storage.example.invalid";
const aclUrl = "https://rest.fal.ai/storage/files/acl?url=" + encodeURIComponent(media.url);
const tokenUrl = "https://rest.fal.ai/storage/auth/token?storage_type=fal-cdn-v3";
const obj = `results/${userId}/${jobId}.png`;
const check = (condition) => { if (!condition) throw new Error("private archive fixture failed"); };

function fixture(overrides = {}) {
  const calls = [];
  return { calls, options: {
    userId, jobId, media, storageOrigin, serviceKey: "synthetic", falKey: "fal-synthetic",
    readCapped: async () => new Uint8Array([1, 2, 3]),
    fetcher: async (url, init) => {
      calls.push(url);
      check(init.redirect === "error");
      if (url === aclUrl) {
        check(init.headers.Authorization === "Key fal-synthetic");
        return Response.json({ default: "forbid", rules: [] });
      }
      if (url === tokenUrl) {
        check(init.headers.Authorization === "Key fal-synthetic");
        check(JSON.parse(init.body).expiration_seconds === 300);
        return Response.json({ token: "short-lived-cdn-token" });
      }
      if (url === media.url) {
        check(init.headers.Authorization === "Bearer short-lived-cdn-token");
        return new Response(null, { headers: { "Content-Type": "image/png" } });
      }
      check(url === `${storageOrigin}/storage/v1/object/studio-private-media/${obj}` && init.method === "POST");
      check(init.headers["Cache-Control"] === "private, no-store");
      return new Response(null, { status: 201 });
    },
    ...overrides,
  }};
}

Deno.test("successful archive exposes only private object metadata", async () => {
  const { options, calls } = fixture();
  const output = await archivePrivateResult(options);
  check(calls.length === 4 && output?.bucket === "studio-private-media" && output?.object_key === obj && !("url" in output));
  const patch = privateResultPatch(output);
  check(patch.status === "COMPLETED" && patch.provider_output_url === null);
});

Deno.test("out of scope result origin causes no fetch", async () => {
  const { options, calls } = fixture({ media: { ...media, url: "https://files.example.invalid/mock.png" } });
  check(await archivePrivateResult(options) === null && calls.length === 0);
});

Deno.test("empty and oversized media fail without storage write", async () => {
  for (const payload of [new Uint8Array(0), new Uint8Array(50 * 1024 * 1024 + 1), null]) {
    const { options, calls } = fixture({ readCapped: async () => payload });
    check(await archivePrivateResult(options) === null && calls.length === 3);
  }
});

Deno.test("wrong media type and storage errors never return a provider URL", async () => {
  for (const mime of ["text/html", "image/png"]) {
    const { options } = fixture({
      fetcher: async url => url === aclUrl ? Response.json({ default: "forbid", rules: [] }) :
        url === tokenUrl ? Response.json({ token: "short-lived-cdn-token" }) :
        url === media.url ? new Response(null, { headers: { "Content-Type": mime } }) : new Response(null, { status: 503 }),
    });
    const patch = privateResultPatch(await archivePrivateResult(options));
    check(patch.status === "FAILED" && patch.output === null && patch.provider_output_url === null);
  }
});

Deno.test("public, shared or unknown vendor ACL fails before retrieving media", async () => {
  for (const acl of [{default:"allow",rules:[]},{default:"forbid",rules:[{user:"another",decision:"allow"}]},{}]) {
    let calls = 0;
    const { options } = fixture({ fetcher: async url => {
      calls++;
      check(url === aclUrl);
      return Response.json(acl);
    } });
    check(await archivePrivateResult(options) === null && calls === 1);
  }
});
Deno.test("token failure does not fetch vendor media or archive", async () => {
  let calls = 0;
  const { options } = fixture({ fetcher: async url => {
    calls++;
    if (url === aclUrl) return Response.json({ default: "forbid", rules: [] });
    check(url === tokenUrl);
    return Response.json({ token: "fal-synthetic" });
  } });
  check(await archivePrivateResult(options) === null && calls === 2);
});
