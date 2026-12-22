# Media References — Operator & Developer Runbook

A living document for anyone wiring image-generation (and other media)
recall into mnueron — on a self-hosted FLUX bucket, on the hosted backend,
or as a client integration. Read end-to-end the first time, then come back
to specific sections when something goes wrong.

> **Design doc** (the why and the data model) lives at
> [`docs/design/media-references.md`](../design/media-references.md).
> **Conceptual overview** belongs at <https://mnueron.com/features/media>.
> This file is the operator's manual: the migration, the integration steps,
> the provider adapters, the failure modes, and recovery.

---

## Why this exists

mnueron remembers prompts as **text**. A generation also produces an
**image**, which lives in someone's bucket/CDN. Today the dashboard shows a
"text prompt" placeholder because nothing connects the memory to its image.

This feature stores the image **by reference** — provider + stable object
key — so:

- the dashboard can render a thumbnail,
- an org's end users can recall *their own* past prompts and pull the image
  back through the SDK/API,
- and it works across providers (FLUX, NightCafe, Ideogram, Midjourney,
  DALL·E, Stable Diffusion, Leonardo, Firefly, …) via small adapters.

We never store image bytes. The durable thing is the reference; a viewable
URL is minted on read.

---

## Mental model in one breath

`API key → org_id (RLS) → namespace → memory{ text + metadata.media[] }`,
filtered per end user by `metadata.end_user_id`, with `source_ref` as the
round-trip key back to the client's own database.

---

## Migration (hosted Postgres)

Additive and backward compatible. Old text-only memories keep working.

```sql
-- 1. media column + index
ALTER TABLE memories
  ADD COLUMN media JSONB NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX idx_memories_media_gin ON memories USING GIN (media);

-- 2. (optional) end-user index for fast per-user recall
CREATE INDEX idx_memories_end_user
  ON memories ((metadata->>'end_user_id'));

-- 3. (optional) scoped tokens for multi-end-user client backends
ALTER TABLE api_tokens ADD COLUMN scope_end_user_id TEXT;

-- 4. backfill legacy { metadata.image_url } → media[]
UPDATE memories
SET media = jsonb_build_array(jsonb_build_object(
      'type','image','provider','unknown',
      'ref', jsonb_build_object('kind','https','url', metadata->>'image_url')))
WHERE metadata ? 'image_url' AND media = '[]'::jsonb;
```

**Local SQLite needs no migration.** Media rides inside `meta_json` under the
`media` key; the provider layer reads `metadata.media` uniformly.

Verify:

```sql
SELECT count(*) FROM memories WHERE media <> '[]'::jsonb;     -- has media
SELECT count(*) FROM memories WHERE metadata ? 'end_user_id'; -- scoped
```

---

## The canonical media object

Every provider adapter must emit this shape (see design doc for full field
docs):

```jsonc
{
  "type": "image",
  "provider": "flux",
  "ref": { "kind": "s3", "bucket": "amziniziobucket",
           "key": "gen/owl-1234.png", "region": "us-east-1", "url": null },
  "external_id": "flux_job_9f2a",
  "prompt": "A majestic owl …",
  "model": "FLUX.1 Schnell",
  "thumb": { "kind": "s3", "key": "gen/owl-1234.thumb.webp" }
}
```

Golden rule: **`ref.key` is durable; `ref.url` is a disposable cache.** Any
renderer must survive `ref.url` being stale.

---

## Integration — client save path

When your app finishes a generation:

```ts
import { Mnueron } from "@mnueron/sdk";
const mn = new Mnueron({ apiKey: process.env.MNUERON_API_KEY }); // mnu_…

const mem = await mn.save(
  `Prompt: ${prompt}\nModel: ${model}`,
  {
    namespace: "elevizio:prompts",
    source: "image-gen",
    source_ref: `flux:${jobId}`,                 // round-trip key
    metadata: {
      end_user_id: endUserId,                     // the ORG's end user
      media: providerAdapter.toMedia(genResponse) // canonical object(s)
    },
  }
);

await db.generations.update(jobId, { mnueron_id: mem.id }); // store both ways
```

Checklist:

- [ ] `source_ref` is your **stable** id, prefixed by provider.
- [ ] `metadata.end_user_id` is set for *every* user-owned generation.
- [ ] You persist `mem.id` next to your own row.
- [ ] `media[].ref` carries a stable key, not just a signed URL.

---

## Integration — client recall path

```ts
const hits = await mn.search("owl at sunset", {
  namespace: "elevizio:prompts",
  k: 12,
  metadata_filter: { end_user_id: endUserId },    // never omit for user views
});

for (const h of hits) {
  for (const m of (h.metadata.media ?? [])) {
    const { url } = await mn.resolveMediaUrl(m.ref); // fresh viewable URL
    render(h.metadata.prompt, url);
  }
}
```

**Always pass `metadata_filter.end_user_id` on end-user views.** Omit it only
for org-admin/analytics queries. Better: hand those backends a **scoped
token** (`scope_end_user_id`) so the server pins the filter and the client
*cannot* leak across its own users.

---

## Resolve-on-read (`POST /v1/media/resolve`)

The one new endpoint. Body `{ ref }` → `{ url, expires_at }`.

```
ref.kind = "https"        → passthrough (return ref.url; assume public)
ref.kind = "s3" | "gcs"   → presign a 5-min GET with the org's stored creds
ref.kind = "provider-id"  → call the provider adapter's resolve()
ref.kind = "data-uri"     → return inline (small previews only)
```

Operator notes:

- Presign TTL default **300s**. Don't raise it to "fix" broken thumbnails —
  fix the caller's caching instead.
- Bucket credentials are stored **per org**, KMS-encrypted, never in the
  memory row. Rotating them is an org-settings action, not a data migration.
- For public/permanent buckets, set `ref.url` at save time and the resolver
  short-circuits — no creds needed.

---

## Provider adapters

Adding a provider is one file implementing `MediaProviderAdapter`
(`toMedia` + `resolve`) and a registry entry. No schema/API/dashboard change.

| Provider          | `ref.kind`        | resolve() does…                          |
|-------------------|-------------------|------------------------------------------|
| FLUX (self-host)  | `s3` / `gcs`      | presign with org bucket creds            |
| NightCafe         | `https`/`provider-id` | passthrough or call NightCafe API    |
| Ideogram          | `https`           | passthrough CDN URL                      |
| Midjourney        | `provider-id`     | resolve via job id                       |
| DALL·E / OpenAI   | `https` (expiring)| **must** re-fetch; URLs expire (~1h)     |
| Stable Diffusion  | `s3`/`data-uri`   | presign or inline                        |
| Leonardo/Firefly  | `https`           | passthrough                              |

Smoke test a new adapter:

```bash
node scripts/media-adapter-check.js --provider ideogram --fixture ./sample.json
# asserts toMedia() emits a valid canonical object and resolve() returns a 200 URL
```

---

## Dashboard rendering

Cards render client-side. When `metadata.media[]` is present, show a
thumbnail; otherwise keep the "text prompt" placeholder. Prefer `thumb` over
the full image, lazy-load, and **fall back to the placeholder on any resolve
failure** so an expired URL never breaks the grid.

After deploy, confirm: open the `elevizio:prompts` namespace — cards that
have `media` should show images; legacy cards still show the placeholder.

---

## Failure modes & recovery

| Symptom | Likely cause | Fix |
|---|---|---|
| Card still shows placeholder | memory has no `metadata.media[]` | check the save path actually sent `media`; run the backfill for legacy `image_url` |
| Thumbnail broken / 403 | `ref.url` expired, or presign creds wrong/rotated | rely on `resolveMediaUrl` (don't store signed URLs); re-check org bucket creds |
| User sees another user's images | `end_user_id` filter omitted | always pass `metadata_filter.end_user_id`; migrate that backend to a scoped token |
| `resolve` 500s for one provider | adapter missing or buggy | check registry has the provider; run `media-adapter-check`; fall back to placeholder |
| Recall returns text but no media | old memory pre-dating this feature | expected; only new saves carry `media` |
| Image deleted at source | object gone from bucket | resolve fails → placeholder; recommend client emit a delete/webhook to prune the memory |

Diagnose a single memory:

```sql
SELECT id, namespace_id, metadata->>'end_user_id' AS end_user,
       jsonb_array_length(media) AS n_media, media
FROM memories WHERE id = '<uuid>';
```

---

## What this feature does NOT do

- It does **not** store image bytes. mnueron holds references only.
- It does **not** host or serve images. The client's bucket/CDN does.
- It does **not** create mnueron accounts for an org's end users. Those are
  carried as `metadata.end_user_id`, not as `users` rows.
- It does **not** change existing tenancy. `org_id` + RLS + `mnu_` tokens are
  reused as-is.
