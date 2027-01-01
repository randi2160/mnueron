# Elevizio integration

How Elevizio gives every one of its end users a searchable memory of their
own image-generation prompts — and pulls the rendered image back — using
mnueron as the memory layer.

> **Pattern:** Elevizio is a multi-user product. Each Elevizio user generates
> images (FLUX, and others) and should later be able to search *their own*
> past prompts and see the image. mnueron stores the prompt + a **media
> reference** (not the bytes), scoped per Elevizio user, behind Elevizio's
> single org API key.

> **Check first which server you use.** The `media` field and `/media/resolve` below
> exist on self-hosted servers only. The hosted service ignores `media`: save
> generated images there with `capturePrompt` / `POST /api/prompts/capture`
> (`output_url`, `output_kind`, `model`, `parameters`) and find them with
> `recallPrompts`. `POST /api/memories/search` answers `{ query, hits }` on hosted.

---

## The shape of the integration

```
Elevizio user generates an image
        │
        ▼
Elevizio backend  ──POST /api/memories──►  mnueron
   (content = prompt text)                 stores: text + media ref + end_user_id
   (media   = [{ provider, ref, ... }])    returns: memory.id
   (metadata.end_user_id = <user>)
        │
   store memory.id next to your DB row
        │
        ▼
Elevizio user searches "owl at sunset"
        │
        ▼
Elevizio backend  ──POST /api/memories/search──►  mnueron
   (metadata_filter.end_user_id = <user>)         returns: matches incl. media
        │
   for each media ref ──POST /api/media/resolve──► fresh viewable URL
        │
        ▼
   render the image on Elevizio's frontend
```

Three identifiers do the work:

| Identifier | Where it lives | Set by |
|---|---|---|
| **org** | derived from Elevizio's `mnu_…` API key (RLS scopes everything) | mnueron |
| **end_user_id** | `metadata.end_user_id` on each memory | Elevizio passes it |
| **prompt id** | `source_ref = "flux:<jobId>"` + the returned `memory.id` | both sides |

The org key isolates Elevizio from every other tenant. `end_user_id`
partitions Elevizio's own users from each other. `source_ref` + `memory.id`
let Elevizio's database and mnueron point at each other.

---

## 1. Save a generation

Send the prompt as `content` (that's the recall signal) and the image as a
**reference** under `media`. Tag the owning end user in `metadata`.

```bash
curl -X POST https://www.mnueron.com/api/memories \
  -H "Authorization: Bearer $ELEVIZIO_MNUERON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "namespace": "elevizio:prompts",
    "source": "image-gen",
    "source_ref": "flux:flux_job_9f2a",
    "content": "Prompt: A majestic owl with multi-colored feathers at sunset\nModel: FLUX.1 Schnell",
    "metadata": { "end_user_id": "elevizio_user_8831" },
    "media": [{
      "type": "image",
      "provider": "flux",
      "ref": { "kind": "s3", "bucket": "amziniziobucket", "key": "gen/owl-9f2a.png", "region": "us-east-1" },
      "external_id": "flux_job_9f2a",
      "prompt": "A majestic owl with multi-colored feathers at sunset",
      "model": "FLUX.1 Schnell"
    }]
  }'
```

The response includes `id` — persist it next to your own generation row.

### TypeScript SDK

```ts
import { Mnueron } from '@mnueron/sdk';
import { toMedia } from 'mnueron/media/adapters'; // provider adapters

const mn = new Mnueron({ apiKey: process.env.ELEVIZIO_MNUERON_KEY });

const mem = await mn.save(
  `Prompt: ${prompt}\nModel: ${model}`,
  {
    namespace: 'elevizio:prompts',
    source: 'image-gen',
    source_ref: `flux:${jobId}`,
    metadata: { end_user_id: endUserId },
    media: toMedia('flux', fluxResponse),   // normalize provider output
  },
);
await db.generations.update(jobId, { mnueron_id: mem.id });
```

### Python SDK

```python
from mnueron import Mnueron

with Mnueron(api_key=ELEVIZIO_MNUERON_KEY) as mn:
    mem = mn.save(
        f"Prompt: {prompt}\nModel: {model}",
        namespace="elevizio:prompts",
        source="image-gen",
        source_ref=f"flux:{job_id}",
        metadata={"end_user_id": end_user_id},
        media=[{
            "type": "image", "provider": "flux",
            "ref": {"kind": "s3", "bucket": "amziniziobucket",
                    "key": f"gen/{job_id}.png", "region": "us-east-1"},
            "external_id": job_id, "prompt": prompt, "model": model,
        }],
    )
    db.save_mnueron_id(job_id, mem.id)
```

---

## 2. Recall a user's prompts

Always filter by `end_user_id` on user-facing views, so one Elevizio user
never sees another's content.

```ts
const hits = await mn.search('owl at sunset', {
  namespace: 'elevizio:prompts',
  k: 12,
  metadata_filter: { end_user_id: endUserId },   // never omit on user views
});
```

```bash
curl -X POST https://www.mnueron.com/api/memories/search \
  -H "Authorization: Bearer $ELEVIZIO_MNUERON_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "query": "owl at sunset", "namespace": "elevizio:prompts", "k": 12,
        "metadata_filter": { "end_user_id": "elevizio_user_8831" } }'
```

> **Harden it with a scoped token.** For Elevizio's backend that proxies many
> users, issue a token with `scope_end_user_id` set. The server then *pins*
> the filter on every read, so a bug in Elevizio's code can't leak across its
> own users. Omit the filter only for Elevizio-internal admin/analytics.

---

## 3. Resolve the image

Each hit carries its `media[]`. Because Elevizio's S3 URLs may be presigned
and expiring, resolve a fresh URL at render time instead of storing one.

```ts
for (const hit of hits) {
  for (const m of hit.media ?? []) {
    const { url } = await mn.resolveMediaUrl(m.ref);
    renderCard(hit.metadata.end_user_id, hit.metadata?.prompt, url);
  }
}
```

- `https` / `data-uri` refs pass through unchanged.
- `s3` / `gcs` refs are presigned server-side (short-lived) when bucket creds
  are configured for the org; otherwise a cached public URL is returned.
- The mnueron **dashboard** renders these automatically as thumbnails.

---

## Provider coverage

Elevizio can switch or mix generators without changing this integration —
only the `provider` + `toMedia()` adapter differ:

| Provider | `ref.kind` | Notes |
|---|---|---|
| FLUX (self-hosted) | `s3` / `gcs` | Elevizio owns the bucket → presign on resolve |
| NightCafe | `https` / `provider-id` | CDN URL or job id |
| Ideogram | `https` | hosted CDN image URLs |
| Midjourney | `provider-id` | resolve via job id |
| DALL·E / OpenAI | `https` (expiring) | **must** resolve on read |

Adapters live in `src/media/adapters.ts` — `toMedia(provider, resp)` and
`resolveMedia(media, ctx)`. Add Leonardo/Firefly/Recraft with one `registerAdapter()` call.

---

## Before you go live — data responsibility

mnueron stores Elevizio's prompt text **as Elevizio sends it**. The hosted API
does **not** strip PII, PHI, or moderate content (see the
[compliance readiness](../compliance/readiness.md) doc). If Elevizio's prompts
can contain personal or regulated data, Elevizio is responsible for
sanitizing before save, or for enabling the mnueron processors described in
that doc. Decide this explicitly before onboarding real users.

---

Last updated 2026-06-11
