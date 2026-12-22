/**
 * Provider-agnostic media adapters.
 *
 * mnueron stores a media *reference* (provider + stable object key), never
 * bytes. Each image-generation provider differs only in two places:
 *   1. how you normalize its API response into our canonical MediaObject
 *      (`toMedia`), and
 *   2. how you turn a stored reference into a viewable URL (`resolve`).
 *
 * Everything else — the schema, the recall path, the dashboard — is shared.
 * Adding a provider is one adapter + one registry entry; no schema/API change.
 *
 * See docs/design/media-references.md and docs/integrations/elevizio.md.
 */

// ── Canonical types (mirror the SDK + server shapes) ────────────────────────

export type MediaKind = 's3' | 'gcs' | 'https' | 'provider-id' | 'data-uri';

export interface MediaRef {
  kind: MediaKind;
  bucket?: string;
  key?: string;
  region?: string;
  url?: string | null;
  /** Provider-specific extras (e.g. a Midjourney job id). */
  [k: string]: unknown;
}

export interface MediaObject {
  type: 'image' | 'video' | 'audio' | 'model3d';
  provider: string;
  ref: MediaRef;
  external_id?: string;
  prompt?: string;
  model?: string;
  params?: Record<string, unknown>;
  thumb?: MediaRef;
  created_at?: string;
}

export interface ResolvedMedia {
  url: string;
  expires_at?: string | null;
}

/**
 * Optional context handed to resolve() — e.g. a presigner for buckets the
 * client owns, or per-provider API keys. Kept generic so adapters stay pure.
 */
export interface ResolveContext {
  /** Presign a GET for an object the caller's org owns. Returns null if unavailable. */
  presign?: (ref: MediaRef) => Promise<ResolvedMedia | null> | ResolvedMedia | null;
  /** Fetch helper (defaults to global fetch). */
  fetch?: typeof fetch;
  /** Arbitrary per-provider secrets, keyed by provider id. */
  secrets?: Record<string, string>;
}

export interface MediaProviderAdapter {
  id: string;
  /** Normalize a raw provider response into one or more canonical media objects. */
  toMedia(resp: unknown): MediaObject[];
  /** Resolve a stored ref into a viewable URL. */
  resolve(ref: MediaRef, ctx?: ResolveContext): Promise<ResolvedMedia>;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function asArray<T>(x: T | T[] | undefined | null): T[] {
  if (x == null) return [];
  return Array.isArray(x) ? x : [x];
}

function pick(obj: any, ...keys: string[]): any {
  for (const k of keys) if (obj && obj[k] != null) return obj[k];
  return undefined;
}

/** Default resolver: passthrough for https/data-uri; presign for s3/gcs if a
 *  presigner is supplied; otherwise fall back to a cached ref.url. */
async function defaultResolve(ref: MediaRef, ctx?: ResolveContext): Promise<ResolvedMedia> {
  if ((ref.kind === 'https' || ref.kind === 'data-uri') && ref.url) {
    return { url: ref.url, expires_at: null };
  }
  if ((ref.kind === 's3' || ref.kind === 'gcs') && ctx?.presign) {
    const signed = await ctx.presign(ref);
    if (signed) return signed;
  }
  if (ref.url) return { url: ref.url, expires_at: null };
  throw new Error(`cannot resolve ${ref.kind} ref without a presigner or cached url`);
}

// ── Adapters ────────────────────────────────────────────────────────────────

/**
 * FLUX (self-hosted): the client owns the output bucket, so the durable ref is
 * an S3/GCS object key and resolve() presigns. Accepts either a normalized
 * `{ jobId, bucket, key, prompt, model }` shape or a raw URL.
 */
export const fluxAdapter: MediaProviderAdapter = {
  id: 'flux',
  toMedia(resp: any): MediaObject[] {
    const items = asArray(pick(resp, 'images', 'outputs', 'data') ?? resp);
    return items.map((it: any) => {
      const key = pick(it, 'key', 'object_key', 's3_key');
      const url = pick(it, 'url', 'image_url', 'output');
      const ref: MediaRef = key
        ? { kind: 's3', bucket: pick(it, 'bucket') ?? pick(resp, 'bucket'),
            key, region: pick(it, 'region') ?? pick(resp, 'region') }
        : { kind: 'https', url };
      return {
        type: 'image', provider: 'flux', ref,
        external_id: pick(it, 'id', 'job_id') ?? pick(resp, 'id', 'job_id'),
        prompt: pick(it, 'prompt') ?? pick(resp, 'prompt'),
        model: pick(it, 'model') ?? pick(resp, 'model') ?? 'FLUX.1',
        params: pick(it, 'params') ?? undefined,
      };
    });
  },
  resolve: defaultResolve,
};

/** NightCafe: hosted CDN URLs (or a job id). Mostly passthrough. */
export const nightcafeAdapter: MediaProviderAdapter = {
  id: 'nightcafe',
  toMedia(resp: any): MediaObject[] {
    const items = asArray(pick(resp, 'images', 'jobs', 'data') ?? resp);
    return items.map((it: any) => {
      const url = pick(it, 'output_image_url', 'image_url', 'url');
      const id = pick(it, 'id', 'job_id');
      const ref: MediaRef = url ? { kind: 'https', url } : { kind: 'provider-id', id };
      return {
        type: 'image', provider: 'nightcafe', ref,
        external_id: id,
        prompt: pick(it, 'prompt', 'text'),
        model: pick(it, 'preset', 'model'),
      };
    });
  },
  resolve: defaultResolve,
};

/** Ideogram: hosted CDN image URLs. Passthrough. */
export const ideogramAdapter: MediaProviderAdapter = {
  id: 'ideogram',
  toMedia(resp: any): MediaObject[] {
    const items = asArray(pick(resp, 'data', 'images') ?? resp);
    return items.map((it: any) => ({
      type: 'image', provider: 'ideogram',
      ref: { kind: 'https', url: pick(it, 'url', 'image_url') },
      external_id: pick(it, 'id'),
      prompt: pick(it, 'prompt'),
      model: pick(it, 'model_version', 'model') ?? 'ideogram',
      params: { resolution: pick(it, 'resolution'), style_type: pick(it, 'style_type') },
    }));
  },
  resolve: defaultResolve,
};

/**
 * Midjourney: no stable public URL — you resolve via the job/message id, so
 * the durable ref is a provider-id. resolve() expects ctx to be able to map an
 * id → URL (left to the integrator; falls back to a cached url if present).
 */
export const midjourneyAdapter: MediaProviderAdapter = {
  id: 'midjourney',
  toMedia(resp: any): MediaObject[] {
    const items = asArray(pick(resp, 'images', 'attachments', 'data') ?? resp);
    return items.map((it: any) => {
      const url = pick(it, 'url', 'proxy_url', 'image_url');
      const id = pick(it, 'id', 'message_id', 'job_id');
      return {
        type: 'image', provider: 'midjourney',
        ref: id ? { kind: 'provider-id', id, url } : { kind: 'https', url },
        external_id: id,
        prompt: pick(it, 'prompt', 'content'),
        model: 'midjourney',
      };
    });
  },
  resolve: defaultResolve,
};

/**
 * DALL·E / OpenAI Images: URLs are short-lived (~1h) OR base64. ALWAYS resolve
 * on read — never persist the signed URL as durable. If b64 is provided we
 * store a data-uri ref (small previews only; large images should be re-hosted).
 */
export const dalleAdapter: MediaProviderAdapter = {
  id: 'dalle',
  toMedia(resp: any): MediaObject[] {
    const items = asArray(pick(resp, 'data') ?? resp);
    return items.map((it: any) => {
      const url = pick(it, 'url');
      const b64 = pick(it, 'b64_json');
      const ref: MediaRef = url
        ? { kind: 'https', url }                       // expiring — resolve on read
        : { kind: 'data-uri', url: b64 ? `data:image/png;base64,${b64}` : undefined };
      return {
        type: 'image', provider: 'dalle', ref,
        prompt: pick(it, 'revised_prompt') ?? pick(resp, 'prompt'),
        model: pick(resp, 'model') ?? 'dall-e-3',
      };
    });
  },
  resolve: defaultResolve,
};

/** Generic fallback: anything that already has an https URL. */
export const httpsAdapter: MediaProviderAdapter = {
  id: 'https',
  toMedia(resp: any): MediaObject[] {
    const items = asArray(resp);
    return items.map((it: any) => ({
      type: 'image', provider: pick(it, 'provider') ?? 'unknown',
      ref: { kind: 'https', url: typeof it === 'string' ? it : pick(it, 'url', 'image_url') },
      prompt: typeof it === 'string' ? undefined : pick(it, 'prompt'),
      model: typeof it === 'string' ? undefined : pick(it, 'model'),
    }));
  },
  resolve: defaultResolve,
};

// ── Registry ────────────────────────────────────────────────────────────────

const REGISTRY = new Map<string, MediaProviderAdapter>();
for (const a of [
  fluxAdapter, nightcafeAdapter, ideogramAdapter,
  midjourneyAdapter, dalleAdapter, httpsAdapter,
]) {
  REGISTRY.set(a.id, a);
}

/** Look up an adapter by provider id, falling back to the generic https one. */
export function getAdapter(provider: string): MediaProviderAdapter {
  return REGISTRY.get(provider) ?? httpsAdapter;
}

/** Register a custom adapter (e.g. Leonardo, Firefly, Recraft). */
export function registerAdapter(adapter: MediaProviderAdapter): void {
  REGISTRY.set(adapter.id, adapter);
}

/** Normalize a provider response straight to canonical media objects. */
export function toMedia(provider: string, resp: unknown): MediaObject[] {
  return getAdapter(provider).toMedia(resp);
}

/** Resolve a stored ref using its provider's adapter. */
export function resolveMedia(
  media: MediaObject,
  ctx?: ResolveContext,
): Promise<ResolvedMedia> {
  return getAdapter(media.provider).resolve(media.thumb ?? media.ref, ctx);
}

export const SUPPORTED_PROVIDERS = [...REGISTRY.keys()];
