# Studio private media cutover (candidate only)

No production change. This migration stages a service-role-only private bucket;
it does not reroute generation, upload, sharing, gallery or history.

## Why a coordinated cutover

- The current Edge function uploads generated outputs and customer inputs into
  `studio-outputs`, returning public URLs. Archive failure can retain the raw
  model URL, and success can still retain that URL as source metadata. The
  gallery reads jobs through the Data API rather than exclusively through Edge.
- Keep static `/originals` and `/showcase` public. Do not flip the legacy bucket
  or copy the entire bucket into showcase.

## Implementation order

1. Provision the private bucket in staging. Verify no authenticated or anonymous
   client may read, write, list, or self-sign its objects. Service-role credentials
   live only in trusted server execution.
2. Add an owner-authenticated reader: accept a job ID, derive user ID from the
   verified session/API credential, resolve server-owned object metadata by
   job ID + owner and not-deleted state, then sign that exact object (≤120s;
   no-store for JSON). Do not accept caller-supplied paths. Do not store signed
   tokens or FAL URLs in the jobs row, analytics, or logs. Refresh expired URLs
   on gallery playback/download without creating a generation request.
3. Make the archive flow store a canonical private object reference, not a
   URL. Ingest only from the expected vendor origin, cap streaming bytes and
   check media type; on archive failure do not release the CDN URL. Use bounded
   retry and an idempotent reconciliation/refund path for terminal failure.
   Apply the same rules to uploads, with expiring provider-only input URLs
   minted immediately before dispatch and an input cleanup policy. Review the
   model provider's retention/CDN controls separately; this bucket cannot
   revoke vendor-side copies.
4. Explicit shares need a separate consented, unguessable application token and
   server revocation gate (or compatible implementation of current share policy).
   Serve through a gated proxy for instant revocation; signed delivery can be
   viewed until its short TTL expires. Deleted jobs should no longer issue links.
   No restrictions can erase files recipients already saved.
5. Dry-run inventory of legacy objects, classify by owned job/upload and active
   sharing, then copy using Storage API, verify media and update row references.
   Preserve intentionally published shares without moving raw customer objects
   into showcase. Only after verifying the migrated gallery, sharing and clients,
   remove legacy objects/revalidate caches under explicit approval and retention
   policy. Previously copied public URLs cannot be made retroactively private.

## Release gates and rollback

Use synthetic fixtures in staging. Verify owner playback/download, expired-link
renewal, default no public asset URL, denied nonowner and anonymous actions,
non-public input handoff, archive fail/refund behavior, delete/restore, share
revocation, API/MCP history, and static showcase. Check anonymous/cross-user
authorization with ordinary test accounts, not production customer data.

If cutover stalls, pause private media generation or leave existing consumers on
a verified compatible version. Never roll back by publishing newly private data.
Roll back the staging-only migration only after proving the bucket is empty and
unused; backfill rollback must retain both metadata mappings until reconciled.

References: [Storage bucket serving](https://supabase.com/docs/guides/storage/buckets/fundamentals),
[Access control](https://supabase.com/docs/guides/storage/security/access-control).

Staging helper `functions/studio/private-media-reference.mjs` enforces the owner and 120s TTL before a future signer is called. Run `deno test supabase/functions/studio/private-media-reference_test.mjs`; the live dispatcher and clients remain deliberately unmodified.
