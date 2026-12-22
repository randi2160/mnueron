# Media References — Design Doc

**Status:** Proposed · **Owner:** platform · **Last updated:** 2026-06-11

A design for letting mnueron remember image-generation outputs (and other
media) **by reference**, in a way that is provider-agnostic, multi-tenant,
and queryable through the existing SDK/API — so an org's end users can
recall their own past prompts *and* pull back the rendered image.

> **Conceptual overview** belongs on <https://mnueron.com/features/media>.
> This file is the engineering design: the data model, the query path,
> the provider abstraction, and the decisions behind them.

---

## The problem (what the screenshots showed)

The dashboard renders prompt memories (`elevizio:prompts`,
`prompts:tenant_canary`, …) as cards with a generic **"text prompt"**
placeholder icon. The generated image never appears, even though the memory
body ends with an `Output: https://…s3…` URL.

That is **expected** today: a memory is text-only. Nothing parses the output
URL, and the card has no `<img>`. The fix is not "store the picture" — it is
"teach mnueron about a media *reference* and render it."

Two questions drove this design:

1. **Does mnueron need to store the image?** No. The client's frontend
   already has the URL, and the bytes already live in the client's bucket.
   mnueron is a memory/recall layer, not a blob store. We store a **durable
   reference**, not pixels.
2. **How does a client query back to a specific prompt for a specific
   user?** Through identifiers that round-trip between the client's DB and
   mnueron — covered in [Identity & the round-trip key](#identity--the-round-trip-key).

---

## Design principles

- **Reference, not bytes.** Store provider + a stable object key (and/or
  URL). Never store image binaries in Postgres/SQLite.
- **Resolve on read.** Because some providers hand out *presigned, expiring*
  URLs, the durable thing we persist is the stable key; a fresh viewable URL
  is minted at query/render time. This works whether the client's URLs are
  permanent or expiring (decision deferred → we design for the safe case).
- **Provider-agnostic.** FLUX, NightCafe, Ideogram, Midjourney, DALL·E,
  Stable Diffusion, Leonardo, Adobe Firefly, Recraft — all fit one shape.
  Provider-specific quirks live in small adapters, not in the schema.
- **Lean on what exists.** The hosted schema already has `org_id`,
  `namespace_id`, `created_by`, RLS, and `mnu_` bearer tokens. We add a
  media layer; we do **not** reinvent tenancy.
- **Backward compatible.** Old text-only memories keep working. Media is
  additive and optional.

---

## What already exists (so we don't rebuild it)

From the current code:

**Hosted Postgres (`server/schema.sql`)** already multi-tenant:

```sql
CREATE TABLE memories (
  id            UUID PRIMARY KEY,
  org_id        UUID NOT NULL REFERENCES orgs(id),
  namespace_id  UUID NOT NULL REFERENCES namespaces(id),
  created_by    UUID REFERENCES users(id),
  content       TEXT NOT NULL,
  tags          TEXT[]  NOT NULL DEFAULT '{}',
  source        TEXT    NOT NULL DEFAULT 'agent',
  source_ref    TEXT,
  metadata      JSONB   NOT NULL DEFAULT '{}'::jsonb,
  embedding     VECTOR(1536),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE POLICY p_memories_isolation ON memories
  USING (org_id::text = current_setting('app.current_org_id', true));
```

**Auth** is `Authorization: Bearer mnu_…`, resolved to `{userId, orgId,
tokenId}`, then `set_config('app.current_org_id', …)` enforces row-level
isolation. **SDKs** (`sdks/typescript`, `sdks/python`, …) already expose
`save()` / `search()` with `metadata` and `metadata_filter`.

**Implication:** the org/user scoping the request asked for is *already
shipped*. The only gaps are (a) a typed media field, (b) `user_id`
threaded as a recall filter, and (c) dashboard rendering.

---

## Data model

### Option chosen: typed `media` array inside `metadata`, promoted to a column on hosted

We keep media inside the existing `metadata` JSONB so **local SQLite and the
SDK need no schema break**, and additionally expose a generated/normalized
column on hosted Postgres for indexed filtering ("only memories that have an
image").

Canonical media object (the contract every provider adapter emits):

```jsonc
{
  "media": [
    {
      "type": "image",              // image | video | audio | model3d
      "provider": "flux",           // flux | nightcafe | ideogram | midjourney
                                    //  | dalle | stable-diffusion | leonardo | ...
      "ref": {                       // how to LOCATE the bytes (provider-agnostic)
        "kind": "s3",               // s3 | gcs | https | provider-id | data-uri
        "bucket": "amziniziobucket",
        "key": "gen/owl-1234.png",  // STABLE key — survives URL expiry
        "region": "us-east-1",
        "url": null                  // optional cached/last-known URL; may expire
      },
      "external_id": "flux_job_9f2a",// provider's own id for this generation
      "prompt": "A majestic owl …", // denormalized for display/search
      "model": "FLUX.1 Schnell",
      "params": { "steps": 4, "seed": 51234, "w": 1024, "h": 1024 },
      "thumb": { "kind": "s3", "key": "gen/owl-1234.thumb.webp" },
      "created_at": "2026-06-11T20:37:00Z"
    }
  ]
}
```

Rules:

- `ref.key` (+ bucket/region or provider-id) is the **durable** locator.
- `ref.url` is a **convenience cache** only. Renderers must treat it as
  possibly-stale and fall back to resolve-on-read.
- Everything else is display/search sugar.

### Hosted column (additive migration)

```sql
ALTER TABLE memories
  ADD COLUMN media JSONB NOT NULL DEFAULT '[]'::jsonb;

-- fast "has an image" / provider filters
CREATE INDEX idx_memories_media_gin ON memories USING GIN (media);

-- backfill: lift any legacy { metadata.image_url } into the media array
UPDATE memories
SET media = jsonb_build_array(jsonb_build_object(
      'type','image','provider','unknown',
      'ref', jsonb_build_object('kind','https','url', metadata->>'image_url')))
WHERE metadata ? 'image_url' AND media = '[]'::jsonb;
```

SQLite stays as-is: media rides inside `meta_json`. The provider/SDK layer
reads `metadata.media` uniformly so local and hosted behave the same.

---

## Identity & the round-trip key

This is the heart of "how does a client query back to a specific prompt for
a specific user." Three identifiers, two of which already exist:

| Identifier        | Where it lives                         | Who sets it |
|-------------------|----------------------------------------|-------------|
| `org_id`          | derived from the `mnu_` API key (RLS)  | mnueron     |
| `user_id`         | `memories.created_by` **and** a `metadata.end_user_id` for the org's *own* end users | client passes it |
| `external_id`     | `source_ref = "<provider>:<id>"` + returned `memory.id` | both sides |

> **Two notions of "user."** `created_by` is the mnueron account/token user.
> But an org (e.g. Elevizio) has *its own* end users, each with their own
> content. Those are **not** mnueron accounts. So the org's end-user id is
> carried as `metadata.end_user_id` (indexed), and recall filters on it.
> The API key still pins `org_id`; `end_user_id` partitions within the org.

**The round-trip:** when a client saves a generation, it sends a
`source_ref = "flux:flux_job_9f2a"` (its own stable id) and gets back
mnueron's `memory.id`. The client stores `memory.id` next to its DB row.
Now either side can resolve the other:

- client has a prompt row → look up `memory.id` → fetch/recall in mnueron.
- mnueron recall hit → payload carries `source_ref` + `end_user_id` +
  `media[].ref` → client joins back to its DB and renders the image.

### Isolation model (per the decision)

**Org namespace + `end_user_id` filter.** One namespace per org-product
(e.g. `elevizio:prompts`), every media memory tagged
`metadata.end_user_id`. The API key enforces `org_id`; `end_user_id`
narrows to a single end user. This keeps org-wide/admin queries possible
(omit the filter) while a normal user request can never see another user's
content (always pass the filter; server can also pin it from a scoped
token — see [Scoped tokens](#scoped-end-user-tokens)).

---

## Query path (SDK → API → store)

### Save a generation

```ts
const mem = await mnueron.save(
  `Prompt: ${prompt}\nModel: ${model}`,           // searchable text
  {
    namespace: "elevizio:prompts",
    source: "image-gen",
    source_ref: `flux:${jobId}`,                    // round-trip key
    metadata: {
      end_user_id: "elevizio_user_8831",            // the ORG's end user
      media: [{
        type: "image", provider: "flux",
        ref: { kind: "s3", bucket: "amziniziobucket",
               key: `gen/${jobId}.png`, region: "us-east-1" },
        external_id: jobId, prompt, model,
      }],
    },
  }
);
// → persist mem.id next to your own DB row
```

### Recall a user's prompts (with images)

```ts
const hits = await mnueron.search("owl at sunset", {
  namespace: "elevizio:prompts",
  k: 12,
  metadata_filter: { end_user_id: "elevizio_user_8831" },  // per-user scope
});

for (const h of hits) {
  for (const m of h.metadata.media ?? []) {
    const url = await mnueron.resolveMediaUrl(m.ref);  // fresh, viewable URL
    render(h.metadata.prompt, url);
  }
}
```

`metadata_filter` already exists in `SearchInput` /`QueryOptions` and maps to
`json_extract(metadata,'$.end_user_id') = ?` (SQLite) / JSONB containment
(Postgres). The only new SDK surface is `resolveMediaUrl()`.

### New API surface (small)

- `POST /v1/media/resolve` — body `{ ref }` → `{ url, expires_at }`. Looks at
  `ref.kind`; for `s3`/`gcs` it mints a short-lived **presigned GET** using
  the org's stored bucket credentials (or returns `ref.url` for public
  buckets / `https` refs). Org-scoped via the same bearer middleware.
- Existing `POST /v1/memories` and `/v1/memories/search` are unchanged except
  they now echo the `media` array.

### Scoped end-user tokens

For client backends that proxy many end users, issue a **scoped token** that
embeds `end_user_id` so the server *forces* the filter — the client cannot
accidentally query across its own users. Add to `api_tokens`:

```sql
ALTER TABLE api_tokens ADD COLUMN scope_end_user_id TEXT;  -- nullable
```

When set, `withTenantScope` also pins `metadata.end_user_id` on every read.

---

## Provider abstraction (NightCafe, Ideogram, Midjourney, …)

The schema is fixed; providers differ only in **how you locate bytes** and
**what their job id looks like**. Each provider is a tiny adapter:

```ts
interface MediaProviderAdapter {
  id: string;                                  // "nightcafe" | "ideogram" | …
  // normalize a provider response → canonical media object(s)
  toMedia(resp: unknown): MediaObject[];
  // turn a stored ref into a viewable URL (presign, sign, or passthrough)
  resolve(ref: MediaRef): Promise<{ url: string; expires_at?: string }>;
}
```

| Provider          | `ref.kind`        | Notes                                            |
|-------------------|-------------------|--------------------------------------------------|
| FLUX (self-hosted)| `s3` / `gcs`      | client owns the bucket → presign on resolve      |
| NightCafe         | `https` / `provider-id` | CDN URL or job id via their API            |
| Ideogram          | `https`           | hosted CDN image URLs                            |
| Midjourney        | `provider-id`     | resolve via job id (no stable public URL)        |
| DALL·E / OpenAI   | `https` (expiring)| **must** resolve-on-read; URLs expire            |
| Stable Diffusion  | `s3` / `data-uri` | self-hosted; bucket or inline small previews     |
| Leonardo / Firefly| `https`           | CDN URLs, often stable                           |

Adding a provider = one adapter file + a row in a registry. No schema, API,
or dashboard change. This is the property that makes mnueron drop into "all
the major players."

---

## Dashboard rendering (the visible fix)

Memory cards are rendered client-side from JSON. The change is: when a memory
has `metadata.media[]`, render a thumbnail instead of the placeholder.

```js
async function cardMedia(mem) {
  const media = mem.metadata?.media ?? [];
  if (!media.length) return placeholder("text prompt");
  const m = media[0];
  const src = m.thumb ? await resolve(m.thumb)
            : m.ref.url ? m.ref.url
            : await resolve(m.ref);               // POST /v1/media/resolve
  return `<img src="${src}" loading="lazy" alt="${escape(m.prompt ?? '')}">`;
}
```

Notes: lazy-load, prefer `thumb` over full image, and fall back to the
placeholder on resolve failure (expired URL, deleted object) so the grid
never breaks.

---

## Security & privacy

- **Isolation** rides existing RLS (`org_id`) plus `end_user_id` filtering;
  scoped tokens make per-user enforcement server-side.
- **Presigned URLs** are short-lived (default 5 min) and minted per request,
  so a leaked URL expires fast. Never persist long-lived signed URLs.
- **Bucket creds** for resolve-on-read are stored per org (KMS-encrypted),
  never in the memory row.
- **No bytes at rest** in mnueron → smaller blast radius, client keeps data
  residency control.

---

## Rollout plan

1. **Schema:** additive `media` column + GIN index + backfill (hosted);
   SQLite no-op. Ship behind no flag — empty arrays are inert.
2. **Provider/SDK:** add `MediaObject` types, `resolveMediaUrl()`, and the
   adapter registry with FLUX + a generic `https` adapter first.
3. **API:** `POST /v1/media/resolve`; echo `media` in existing responses.
4. **Dashboard:** thumbnail rendering with placeholder fallback.
5. **Adapters:** NightCafe, Ideogram, DALL·E, Midjourney as follow-ups.
6. **Scoped tokens:** `scope_end_user_id` for multi-end-user backends.

Each step is independently shippable and backward compatible.

---

## Open questions

- **URL lifetime:** client hasn't confirmed permanent vs presigned. We
  design for resolve-on-read either way; if URLs are permanent/public we can
  short-circuit by storing `ref.url` and skipping the resolve call.
- **Embeddings on prompts:** do we embed the prompt text (yes — that's the
  recall signal) and optionally CLIP-embed the image for visual similarity
  search later? Out of scope for v1, but the `media` shape leaves room.
- **Retention:** when a client deletes an image, do they call
  `DELETE /v1/memories/:id` or just let resolve fail? Recommend a webhook.
