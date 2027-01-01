/**
 * mnueron hosted backend — minimal Express skeleton.
 *
 * What this file shows (the load-bearing bits — fill in the rest as you ship):
 *   1. Bearer-token auth that resolves to (user, org).
 *   2. Setting `app.current_org_id` on every connection so Postgres RLS
 *      enforces tenant isolation.
 *   3. Hybrid recall (BM25 via tsvector + cosine via pgvector).
 *   4. Bulk-save endpoint for the importer.
 *
 * Run:
 *   psql $DATABASE_URL < server/schema.sql
 *   npm install express pg @types/pg
 *   tsx server/index.ts
 *
 * Hosted-mode env vars on the client side:
 *   MNUERON_API_URL=https://api.your-mnueron.com
 *   MNUERON_API_TOKEN=mn_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
 */
// Load server/.env (DATABASE_URL, ADMIN_DATABASE_URL, PORT, ANTHROPIC_API_KEY, ...).
// Safe to call even when the file doesn't exist — dotenv just no-ops.
import 'dotenv/config';
import express from 'express';
import { Pool, PoolClient } from 'pg';
import { createHash, createHmac, randomUUID, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeMemory, summarizeBatch } from './summarizer.js';

const PORT = parseInt(process.env.PORT ?? '3111', 10);
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://localhost:5432/mnueron';
// For signup/login we need to write to `users`, `orgs`, `api_tokens` which
// the restricted `mnueron_app`/`authenticated` role typically cannot do.
// Set ADMIN_DATABASE_URL to a connection string with broader privileges
// (Supabase: the service_role pooler URL). If unset, falls back to DATABASE_URL.
const ADMIN_DATABASE_URL = process.env.ADMIN_DATABASE_URL ?? DATABASE_URL;
const BCRYPT_ROUNDS = parseInt(process.env.BCRYPT_ROUNDS ?? '10', 10);
// Which Postgres role to SET ROLE to inside withTenantScope so Row-Level
// Security applies. Standalone schema.sql uses `mnueron_app`; Supabase uses
// `authenticated` (their preconfigured RLS role). Override per-deployment.
const APP_ROLE = process.env.MNUERON_APP_ROLE ?? 'mnueron_app';

const pool = new Pool({ connectionString: DATABASE_URL });
const adminPool = new Pool({ connectionString: ADMIN_DATABASE_URL });

const HERE = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Auth: bearer token → (user_id, org_id)
// ---------------------------------------------------------------------------

interface AuthContext {
  userId: string;
  orgId: string;
  tokenId: string;
}

async function resolveToken(rawToken: string): Promise<AuthContext | null> {
  const hash = createHash('sha256').update(rawToken).digest('hex');
  const { rows } = await pool.query(
    `SELECT id, user_id, org_id
       FROM api_tokens
      WHERE token_hash = $1
        AND (expires_at IS NULL OR expires_at > NOW())`,
    [hash],
  );
  if (rows.length === 0) return null;
  // best-effort last_used update (don't await)
  pool.query(`UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1`, [rows[0].id]).catch(() => {});
  return { tokenId: rows[0].id, userId: rows[0].user_id, orgId: rows[0].org_id };
}

declare module 'express-serve-static-core' {
  interface Request { auth?: AuthContext; }
}

async function authMiddleware(req: express.Request, res: express.Response, next: express.NextFunction) {
  const header = req.header('authorization') ?? '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m) { res.status(401).json({ error: 'missing bearer token' }); return; }
  const ctx = await resolveToken(m[1]);
  if (!ctx) { res.status(401).json({ error: 'invalid token' }); return; }
  req.auth = ctx;
  next();
}

// Helper: run a query with RLS scope set to this request's org.
async function withTenantScope<T>(
  ctx: AuthContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    // Set the GUC. set_config(name, value, is_local=true) keeps it for this txn only.
    await client.query(`SELECT set_config('app.current_org_id', $1, false)`, [ctx.orgId]);
    // Switch to the restricted role so RLS policies apply.
    // Role name is configurable via MNUERON_APP_ROLE (default `mnueron_app`,
    // Supabase deployments should set this to `authenticated`).
    await client.query(`SET ROLE ${quoteIdent(APP_ROLE)}`);
    return await fn(client);
  } finally {
    await client.query(`RESET ROLE`).catch(() => {});
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Token / password helpers
// ---------------------------------------------------------------------------

interface TokenMaterial {
  raw: string;       // `mnu_xxx…` — shown to user once, never stored
  hash: string;      // sha256 of raw — stored in api_tokens.token_hash
  prefix: string;    // first 12 chars (`mnu_xxxxxxxx`) — display only
}

function generateToken(): TokenMaterial {
  const body = randomBytes(32).toString('base64url');
  const raw = `mnu_${body}`;
  const hash = createHash('sha256').update(raw).digest('hex');
  return { raw, hash, prefix: raw.slice(0, 12) };
}

function isValidEmail(s: unknown): s is string {
  return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;
}
function isValidPassword(s: unknown): s is string {
  return typeof s === 'string' && s.length >= 8 && s.length <= 256;
}
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'org';
}

// ---------------------------------------------------------------------------
// Embeddings — pluggable. Default to OpenAI text-embedding-3-small.
// ---------------------------------------------------------------------------

async function embed(text: string): Promise<number[] | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null; // fall through to BM25-only
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'text-embedding-3-small', input: text }),
  });
  if (!res.ok) return null;
  const data: any = await res.json();
  return data.data?.[0]?.embedding ?? null;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json({ limit: '4mb' }));

// The hosted service has these routes under /api, and that is where the SDKs
// look. /v1 is the older name here; both work.
app.use((req, _res, next) => {
  if (req.url.startsWith('/api/')) req.url = req.url.startsWith('/api/health') ? '/health' : `/v1/${req.url.slice('/api/'.length)}`;
  next();
});

// Express 4 doesn't catch errors from async handlers: one bad id in a URL would
// leave the caller waiting for ever. Hand them to the error handler at the end.
for (const verb of ['get', 'post', 'patch', 'delete'] as const) {
  const add = (app as any)[verb].bind(app);
  (app as any)[verb] = (path: string, ...handlers: express.RequestHandler[]) =>
    add(path, ...handlers.map((h): express.RequestHandler => (req, res, next) => {
      Promise.resolve(h(req, res, next)).catch(next);
    }));
}

app.get('/health', (_req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------------------
// Auth: signup / login / me / token management
//
// These endpoints write to identity tables (users, orgs, api_tokens). They
// run on `adminPool`, which connects with a Postgres role that has the
// necessary INSERT/UPDATE grants. In Supabase that means using the
// service_role connection string. In a standalone Postgres deployment that
// means a user with privileges on these tables (often `postgres` itself).
// ---------------------------------------------------------------------------

// Serve static auth pages (./auth.html if present)
app.get('/signup', async (_req, res) => {
  try {
    const html = await readFile(join(HERE, 'auth.html'), 'utf8');
    res.type('text/html').send(html.replace('{{mode}}', 'signup'));
  } catch {
    res.status(404).send('auth page missing');
  }
});
app.get('/login', async (_req, res) => {
  try {
    const html = await readFile(join(HERE, 'auth.html'), 'utf8');
    res.type('text/html').send(html.replace('{{mode}}', 'login'));
  } catch {
    res.status(404).send('auth page missing');
  }
});

// POST /v1/auth/signup
// Body: { email, password, name?, org_name? }
// Returns: { user, org, token } where `token` is the raw `mnu_…` string
//          (shown ONCE — client must persist it).
app.post('/v1/auth/signup', async (req, res) => {
  const { email, password, name, org_name } = req.body ?? {};
  if (!isValidEmail(email))    { res.status(400).json({ error: 'valid email required' }); return; }
  if (!isValidPassword(password)) { res.status(400).json({ error: 'password must be 8+ chars' }); return; }

  const client = await adminPool.connect();
  try {
    // already exists?
    const dup = await client.query(`SELECT 1 FROM users WHERE email = $1`, [email]);
    if (dup.rowCount && dup.rowCount > 0) {
      res.status(409).json({ error: 'email already registered' });
      return;
    }

    const password_hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const token = generateToken();
    const orgSlug = `${slugify(name || email.split('@')[0])}-${randomBytes(3).toString('hex')}`;
    const orgDisplayName = org_name || `${(name || email.split('@')[0])}'s workspace`;

    await client.query('BEGIN');
    try {
      const ur = await client.query(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id`,
        [email, name ?? null, password_hash],
      );
      const userId = ur.rows[0].id;

      const orr = await client.query(
        `INSERT INTO orgs (slug, name) VALUES ($1, $2) RETURNING id`,
        [orgSlug, orgDisplayName],
      );
      const orgId = orr.rows[0].id;

      await client.query(
        `INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [orgId, userId],
      );

      const tr = await client.query(
        `INSERT INTO api_tokens (user_id, org_id, token_hash, prefix, name)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, created_at`,
        [userId, orgId, token.hash, token.prefix, 'default'],
      );
      await client.query('COMMIT');

      res.status(201).json({
        user:  { id: userId, email, name: name ?? null },
        org:   { id: orgId, slug: orgSlug, name: orgDisplayName },
        token: { raw: token.raw, id: tr.rows[0].id, prefix: token.prefix, created_at: +new Date(tr.rows[0].created_at) },
      });
    } catch (e: any) {
      await client.query('ROLLBACK');
      throw e;
    }
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'signup failed' });
  } finally {
    client.release();
  }
});

// POST /v1/auth/login
// Body: { email, password }
// Returns: { user, org, token } — issues a fresh token on each successful login.
app.post('/v1/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!isValidEmail(email))    { res.status(400).json({ error: 'valid email required' }); return; }
  if (typeof password !== 'string' || !password) {
    res.status(400).json({ error: 'password required' }); return;
  }

  const client = await adminPool.connect();
  try {
    const ur = await client.query(
      `SELECT id, email, name, password_hash FROM users WHERE email = $1`,
      [email],
    );
    if (ur.rowCount === 0 || !ur.rows[0].password_hash) {
      // Same response for missing user and wrong password — don't reveal which.
      res.status(401).json({ error: 'invalid email or password' });
      return;
    }
    const user = ur.rows[0];
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      res.status(401).json({ error: 'invalid email or password' });
      return;
    }

    // Find any org the user belongs to. For users with multiple orgs we pick
    // the oldest membership; future "switch org" is a separate endpoint.
    const orgr = await client.query(
      `SELECT o.id, o.slug, o.name
         FROM orgs o
         JOIN org_members m ON m.org_id = o.id
        WHERE m.user_id = $1
        ORDER BY m.joined ASC
        LIMIT 1`,
      [user.id],
    );
    if (orgr.rowCount === 0) {
      res.status(500).json({ error: 'user has no org membership' });
      return;
    }
    const org = orgr.rows[0];

    const token = generateToken();
    const tr = await client.query(
      `INSERT INTO api_tokens (user_id, org_id, token_hash, prefix, name)
       VALUES ($1, $2, $3, $4, 'login')
       RETURNING id, created_at`,
      [user.id, org.id, token.hash, token.prefix],
    );
    await client.query(`UPDATE users SET last_login_at = NOW() WHERE id = $1`, [user.id]);

    res.json({
      user:  { id: user.id, email: user.email, name: user.name },
      org:   { id: org.id, slug: org.slug, name: org.name },
      token: { raw: token.raw, id: tr.rows[0].id, prefix: token.prefix, created_at: +new Date(tr.rows[0].created_at) },
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'login failed' });
  } finally {
    client.release();
  }
});

// GET /v1/auth/me
app.get('/v1/auth/me', authMiddleware, async (req, res) => {
  const client = await adminPool.connect();
  try {
    const r = await client.query(
      `SELECT u.id, u.email, u.name, u.last_login_at, o.id AS org_id, o.slug AS org_slug, o.name AS org_name
         FROM users u
         JOIN api_tokens t ON t.user_id = u.id
         JOIN orgs o ON o.id = t.org_id
        WHERE t.id = $1`,
      [req.auth!.tokenId],
    );
    if (r.rowCount === 0) { res.status(404).json({ error: 'not found' }); return; }
    const row = r.rows[0];
    res.json({
      user: { id: row.id, email: row.email, name: row.name, last_login_at: row.last_login_at },
      org:  { id: row.org_id, slug: row.org_slug, name: row.org_name },
    });
  } finally {
    client.release();
  }
});

// GET /v1/auth/tokens  — list this user's tokens (hashes never returned)
app.get('/v1/auth/tokens', authMiddleware, async (req, res) => {
  const client = await adminPool.connect();
  try {
    const r = await client.query(
      `SELECT id, prefix, name, last_used_at, expires_at, created_at
         FROM api_tokens
        WHERE user_id = $1 AND org_id = $2
        ORDER BY created_at DESC`,
      [req.auth!.userId, req.auth!.orgId],
    );
    res.json(r.rows);
  } finally {
    client.release();
  }
});

// POST /v1/auth/tokens  — issue a new token bound to the current (user, org)
app.post('/v1/auth/tokens', authMiddleware, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 64) : null;
  const token = generateToken();
  const client = await adminPool.connect();
  try {
    const r = await client.query(
      `INSERT INTO api_tokens (user_id, org_id, token_hash, prefix, name)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, created_at`,
      [req.auth!.userId, req.auth!.orgId, token.hash, token.prefix, name],
    );
    res.status(201).json({
      id: r.rows[0].id, prefix: token.prefix, name,
      created_at: +new Date(r.rows[0].created_at),
      raw: token.raw,                              // shown ONCE
    });
  } finally {
    client.release();
  }
});

// DELETE /v1/auth/tokens/:id  — revoke
app.delete('/v1/auth/tokens/:id', authMiddleware, async (req, res) => {
  const client = await adminPool.connect();
  try {
    const r = await client.query(
      `DELETE FROM api_tokens
        WHERE id = $1 AND user_id = $2 AND org_id = $3`,
      [req.params.id, req.auth!.userId, req.auth!.orgId],
    );
    res.status(r.rowCount && r.rowCount > 0 ? 204 : 404).end();
  } finally {
    client.release();
  }
});

// POST /v1/memories — save one
app.post('/v1/memories', authMiddleware, async (req, res) => {
  const raw = req.body ?? {};
  if (typeof raw.content !== 'string' || !raw.content) {
    res.status(400).json({ error: 'content required' });
    return;
  }
  // W3: run summarizer transform first. If summarization is configured
  // (ANTHROPIC_API_KEY set) and content qualifies (long enough + matching
  // role), this replaces `content` with a high-signal summary and stashes
  // the original in `metadata.original_content`. Otherwise it returns the
  // input unchanged (fail-open).
  const input = await summarizeMemory({
    content: raw.content,
    namespace: raw.namespace ?? 'default',
    tags: raw.tags ?? [],
    source: raw.source ?? 'agent',
    source_ref: raw.source_ref,
    metadata: raw.metadata,
  });
  // Embed AFTER summarization so the vector reflects what's actually stored.
  const embedding = await embed(input.content);

  const result = await withTenantScope(req.auth!, async (c) => {
    // upsert namespace
    const nsr = await c.query(
      `INSERT INTO namespaces (org_id, name) VALUES ($1, $2)
         ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [req.auth!.orgId, input.namespace],
    );
    const namespaceId = nsr.rows[0].id;
    // `media` is a provider-agnostic array of media references (see
    // docs/design/media-references.md). Optional + backward compatible.
    const media = Array.isArray(raw.media) ? raw.media : [];
    const r = await c.query(
      `INSERT INTO memories
         (org_id, namespace_id, created_by, content, tags, source, source_ref, metadata, media, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, created_at, updated_at`,
      [
        req.auth!.orgId, namespaceId, req.auth!.userId,
        input.content, input.tags ?? [], input.source ?? 'agent',
        input.source_ref ?? null, input.metadata ?? {},
        JSON.stringify(media),
        embedding ? `[${embedding.join(',')}]` : null,
      ],
    );
    await c.query(
      `INSERT INTO audit_log (org_id, user_id, actor_token, action, target_id)
       VALUES ($1, $2, $3, 'memory.save', $4)`,
      [req.auth!.orgId, req.auth!.userId, req.auth!.tokenId, r.rows[0].id],
    );
    return r.rows[0];
  });

  res.json({
    id: result.id,
    namespace: input.namespace,
    content: input.content,
    tags: input.tags ?? [],
    source: input.source,
    source_ref: input.source_ref,
    metadata: input.metadata,
    media: Array.isArray(raw.media) ? raw.media : [],
    created_at: +new Date(result.created_at),
    updated_at: +new Date(result.updated_at),
  });
});

// POST /v1/memories/search — hybrid recall
app.post('/v1/memories/search', authMiddleware, async (req, res) => {
  const { query, namespace, tags } = req.body ?? {};
  const k = clampInt(String(req.body?.k ?? ''), 10, 1, 100);
  if (typeof query !== 'string' || !query) { res.status(400).json({ error: 'query required' }); return; }
  const f = readFilters(req.body ?? {});
  if (typeof f === 'string') { res.status(400).json({ error: f }); return; }
  const q_emb = await embed(query);

  const rows = await withTenantScope(req.auth!, async (c) => {
    // BM25 via ts_rank_cd. Vector similarity via cosine distance if we have an embedding.
    // We blend the two with simple reciprocal-rank fusion.
    if (q_emb) {
      const r = await c.query(
        `WITH bm AS (
            SELECT m.id, ts_rank_cd(content_tsv, plainto_tsquery('english', $1)) AS s
              FROM memories m
              JOIN namespaces ns ON ns.id = m.namespace_id
             WHERE content_tsv @@ plainto_tsquery('english', $1)
               AND ($2::text IS NULL OR ns.name = $2)
               AND ($3::text[] IS NULL OR m.tags && $3)
               AND ${filterSql(6)}
             ORDER BY s DESC LIMIT 50
         ),
         vec AS (
            SELECT m.id, 1 - (m.embedding <=> $4::vector) AS s
              FROM memories m
              JOIN namespaces ns ON ns.id = m.namespace_id
             WHERE m.embedding IS NOT NULL
               AND ($2::text IS NULL OR ns.name = $2)
               AND ($3::text[] IS NULL OR m.tags && $3)
               AND ${filterSql(6)}
             ORDER BY m.embedding <=> $4::vector ASC LIMIT 50
         ),
         fused AS (
            SELECT id, SUM(score) AS score FROM (
               SELECT id, 1.0/(60 + ROW_NUMBER() OVER (ORDER BY s DESC)) AS score FROM bm
               UNION ALL
               SELECT id, 1.0/(60 + ROW_NUMBER() OVER (ORDER BY s DESC)) AS score FROM vec
            ) x GROUP BY id
         )
         SELECT m.*, ns.name AS namespace_name, f.score
           FROM fused f
           JOIN memories m ON m.id = f.id
           JOIN namespaces ns ON ns.id = m.namespace_id
          ORDER BY f.score DESC
          LIMIT $5`,
        [query, namespace ?? null, tags ?? null, `[${q_emb.join(',')}]`, k, ...f],
      );
      return r.rows;
    }
    return keywordSearch(c, query, namespace ?? null, tags ?? null, k, 0, f);
  });

  res.json(rows.map(serializeMemoryRow));
});

// POST /v1/memories/search/bulk — up to 25 keyword searches in one request
app.post('/v1/memories/search/bulk', authMiddleware, async (req, res) => {
  const queries = Array.isArray(req.body?.queries)
    ? req.body.queries.filter((q: unknown): q is string => typeof q === 'string' && q.trim() !== '') : [];
  if (queries.length === 0 || queries.length > 25) { res.status(400).json({ error: 'queries must hold 1 to 25 searches' }); return; }
  const f = readFilters(req.body);
  if (typeof f === 'string') { res.status(400).json({ error: f }); return; }
  const k = clampInt(String(req.body.k ?? ''), 5, 1, 50);
  const namespace = typeof req.body.namespace === 'string' ? req.body.namespace : null;
  const results = await withTenantScope(req.auth!, async (c) => {
    const out = [];
    for (const query of queries) out.push({ query, hits: (await keywordSearch(c, query, namespace, null, k, 0, f)).map(serializeMemoryRow) });
    return out;
  });
  res.json({ results });
});

// POST /v1/memories/bulk — used by the importer
app.post('/v1/memories/bulk', authMiddleware, async (req, res) => {
  const items = (req.body?.items ?? []) as any[];
  if (!Array.isArray(items)) { res.status(400).json({ error: 'items[] required' }); return; }

  // W3: run summarizer in parallel across the batch BEFORE inserting.
  // summarizeBatch is fail-open per-item — failures fall through to the
  // original content.
  const transformed = await summarizeBatch(
    items.map(it => ({
      content: String(it.content ?? ''),
      namespace: it.namespace ?? 'default',
      tags: it.tags ?? [],
      source: it.source ?? 'import',
      source_ref: it.source_ref,
      metadata: it.metadata,
    })),
  );

  let saved = 0, errors = 0;
  await withTenantScope(req.auth!, async (c) => {
    for (const item of transformed) {
      try {
        const ns = item.namespace ?? 'default';
        const nsr = await c.query(
          `INSERT INTO namespaces (org_id, name) VALUES ($1, $2)
             ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [req.auth!.orgId, ns],
        );
        await c.query(
          `INSERT INTO memories
             (org_id, namespace_id, created_by, content, tags, source, source_ref, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            req.auth!.orgId, nsr.rows[0].id, req.auth!.userId,
            item.content, item.tags ?? [], item.source ?? 'import',
            item.source_ref ?? null, item.metadata ?? {},
          ],
        );
        saved++;
      } catch {
        errors++;
      }
    }
  });
  // Embeddings get filled in by an async worker — return immediately.
  res.json({ saved, errors });
});

// GET /v1/namespaces
app.get('/v1/namespaces', authMiddleware, async (req, res) => {
  const rows = await withTenantScope(req.auth!, async (c) => {
    const r = await c.query(
      `SELECT ns.name,
              COUNT(m.*)::int AS count,
              COALESCE(MAX(m.updated_at), ns.created_at) AS last_updated
         FROM namespaces ns
         LEFT JOIN memories m ON m.namespace_id = ns.id
        GROUP BY ns.id, ns.name, ns.created_at
        ORDER BY last_updated DESC`,
    );
    return r.rows;
  });
  res.json(rows.map(r => ({
    name: r.name, count: r.count, last_updated: +new Date(r.last_updated),
  })));
});

// GET /v1/memories — list (used by the dashboard's empty-query browse view).
// Optional query params: q (keyword search), namespace, limit (1–500, default
// 50), offset, created_after/before, updated_after/before, metadata_filter.
// Returns the newest memories first.
app.get('/v1/memories', authMiddleware, async (req, res) => {
  const namespace = (typeof req.query.namespace === 'string' && req.query.namespace) || null;
  const limit = clampInt(req.query.limit, 50, 1, 500);
  const offset = clampInt(req.query.offset, 0, 0, 100_000);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const f = readFilters(req.query);
  if (typeof f === 'string') { res.status(400).json({ error: f }); return; }
  const rows = await withTenantScope(req.auth!, async (c) => {
    if (q) return keywordSearch(c, q, namespace, null, limit, offset, f);
    const r = await c.query(
      `SELECT m.*, ns.name AS namespace_name
         FROM memories m
         JOIN namespaces ns ON ns.id = m.namespace_id
        WHERE ($1::text IS NULL OR ns.name = $1)
          AND ${filterSql(4)}
        ORDER BY m.updated_at DESC
        LIMIT $2 OFFSET $3`,
      [namespace, limit, offset, ...f],
    );
    return r.rows;
  });
  res.json(rows.map(serializeMemoryRow));
});

// GET /v1/memories/:id — single memory by id.
app.get('/v1/memories/:id', authMiddleware, async (req, res) => {
  const rows = await withTenantScope(req.auth!, async (c) => {
    const r = await c.query(
      `SELECT m.*, ns.name AS namespace_name
         FROM memories m
         JOIN namespaces ns ON ns.id = m.namespace_id
        WHERE m.id = $1`,
      [req.params.id],
    );
    return r.rows;
  });
  if (rows.length === 0) { res.status(404).json({ error: 'not found' }); return; }
  res.json(serializeMemoryRow(rows[0]));
});

// GET /v1/stats — totals for the dashboard header. Computed from namespaces,
// so this is one fast aggregate query, not a scan of memories.
app.get('/v1/stats', authMiddleware, async (req, res) => {
  const stats = await withTenantScope(req.auth!, async (c) => {
    const r = await c.query(
      `SELECT
          COUNT(m.*)::int                                    AS total,
          COUNT(DISTINCT m.namespace_id)::int                AS namespaces,
          COALESCE(MAX(EXTRACT(EPOCH FROM m.updated_at) * 1000), 0)::bigint AS latest
         FROM memories m`,
    );
    return r.rows[0];
  });
  res.json({
    total: Number(stats.total ?? 0),
    namespaces: Number(stats.namespaces ?? 0),
    latest: Number(stats.latest ?? 0),
  });
});

// PATCH /v1/memories/:id — change part of a memory. metadata is merged; a key
// sent as null is removed.
app.patch('/v1/memories/:id', authMiddleware, async (req, res) => {
  const { content, tags, namespace, metadata } = req.body ?? {};
  if (content == null && tags == null && namespace == null && metadata == null) { res.status(400).json({ error: 'no patchable fields supplied' }); return; }
  if (content != null && (typeof content !== 'string' || !content)) { res.status(400).json({ error: 'content must be a string' }); return; }
  const embedding = content != null ? await embed(content) : null;
  const row = await withTenantScope(req.auth!, async (c) => {
    let namespaceId = null;
    if (typeof namespace === 'string' && namespace) {
      const found = await c.query(`SELECT 1 FROM memories WHERE id = $1`, [req.params.id]);
      if (found.rows.length === 0) return null;
      namespaceId = (await c.query(
        `INSERT INTO namespaces (org_id, name) VALUES ($1, $2)
           ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [req.auth!.orgId, namespace])).rows[0].id;
    }
    const isObject = metadata && typeof metadata === 'object' && !Array.isArray(metadata);
    const keep = isObject ? Object.fromEntries(Object.entries(metadata).filter(([, v]) => v !== null)) : {};
    const drop = isObject ? Object.keys(metadata).filter((key) => metadata[key] === null) : [];
    const r = await c.query(
      `UPDATE memories SET
          content      = COALESCE($2, content),
          embedding    = CASE WHEN $2::text IS NULL THEN embedding ELSE $3::vector END,
          tags         = COALESCE($4::text[], tags),
          namespace_id = COALESCE($5::uuid, namespace_id),
          metadata     = (metadata || $6::jsonb) - $7::text[],
          updated_at   = NOW()
        WHERE id = $1 RETURNING id`,
      [req.params.id, content ?? null, embedding ? `[${embedding.join(',')}]` : null,
        Array.isArray(tags) ? tags.map(String) : null, namespaceId, JSON.stringify(keep), drop]);
    if (r.rows.length === 0) return null;
    await c.query(
      `INSERT INTO audit_log (org_id, user_id, actor_token, action, target_id) VALUES ($1, $2, $3, 'memory.update', $4)`,
      [req.auth!.orgId, req.auth!.userId, req.auth!.tokenId, req.params.id]);
    return (await c.query(
      `SELECT m.*, ns.name AS namespace_name FROM memories m JOIN namespaces ns ON ns.id = m.namespace_id WHERE m.id = $1`,
      [req.params.id])).rows[0];
  });
  if (!row) { res.status(404).json({ error: 'not found' }); return; }
  res.json(serializeMemoryRow(row));
});

// DELETE /v1/memories/:id
app.delete('/v1/memories/:id', authMiddleware, async (req, res) => {
  await withTenantScope(req.auth!, async (c) => {
    await c.query(`DELETE FROM memories WHERE id = $1`, [req.params.id]);
    await c.query(
      `INSERT INTO audit_log (org_id, user_id, actor_token, action, target_id)
       VALUES ($1, $2, $3, 'memory.delete', $4)`,
      [req.auth!.orgId, req.auth!.userId, req.auth!.tokenId, req.params.id],
    );
  });
  res.status(204).end();
});

// ---------------------------------------------------------------------------
// Media: resolve a stored media reference into a viewable URL.
//
// mnueron stores a *reference* (provider + stable object key), never bytes.
// This endpoint mints a fresh, viewable URL on demand:
//   - https / data-uri  → passthrough (assumed public / inline)
//   - s3 / gcs          → presign a short-lived GET if creds are configured,
//                         else fall back to a cached ref.url if present
//   - provider-id       → requires a provider adapter (not bundled)
// See docs/design/media-references.md.
// ---------------------------------------------------------------------------
app.post('/v1/media/resolve', authMiddleware, async (req, res) => {
  const ref = req.body?.ref;
  if (!ref || typeof ref !== 'object') {
    res.status(400).json({ error: 'ref object required' });
    return;
  }
  const kind = (ref as any).kind;
  try {
    if (kind === 'https' || kind === 'data-uri') {
      if (typeof (ref as any).url !== 'string') {
        res.status(422).json({ error: `${kind} ref requires a url` });
        return;
      }
      res.json({ url: (ref as any).url, expires_at: null });
      return;
    }
    if (kind === 's3') {
      const signed = presignS3Get(ref as any);
      if (signed) { res.json(signed); return; }
      if (typeof (ref as any).url === 'string') { res.json({ url: (ref as any).url, expires_at: null }); return; }
      res.status(422).json({ error: 's3 ref needs server S3 creds (MNUERON_S3_*) or a cached url' });
      return;
    }
    if (kind === 'gcs') {
      if (typeof (ref as any).url === 'string') { res.json({ url: (ref as any).url, expires_at: null }); return; }
      res.status(501).json({ error: 'gcs signing not configured; provide a cached url' });
      return;
    }
    if (kind === 'provider-id') {
      res.status(501).json({ error: 'provider-id resolution requires a provider adapter' });
      return;
    }
    res.status(400).json({ error: `unknown ref.kind: ${String(kind)}` });
  } catch (e: any) {
    res.status(500).json({ error: e?.message ?? 'resolve failed' });
  }
});

// ---------------------------------------------------------------------------
// Docs publishing — admin-authored documents that surface in the dashboard
// "Docs" section. Two scopes: global product docs (org_id NULL) and per-org
// docs. Visibility: draft | internal | public. See docs/design/docs-publishing.md.
//
// Docs are NOT under org RLS (global docs have NULL org_id), so every handler
// runs on adminPool with explicit visibility + membership checks.
// ---------------------------------------------------------------------------

// GET /v1/docs — list docs visible to the caller.
//   Always: global docs that are public (and, for the platform org's admins,
//   global drafts/internal). Plus: the caller's org docs filtered by role.
app.get('/v1/docs', authMiddleware, async (req, res) => {
  const role = await getOrgRole(req.auth!.userId, req.auth!.orgId);
  const isAdmin = isAdminRole(role);
  const platformAdmin = await isPlatformAdmin(req.auth!.userId);
  const { rows } = await adminPool.query(
    `SELECT id, org_id, slug, title, category, visibility, created_by, created_at, updated_at
       FROM docs
      WHERE
        -- global docs
        (org_id IS NULL AND (visibility = 'public' OR visibility = 'internal' OR $3::bool))
        -- this org's docs
        OR (org_id = $1 AND (visibility IN ('public','internal') OR $2::bool))
      ORDER BY (org_id IS NULL) DESC, category NULLS LAST, title`,
    [req.auth!.orgId, isAdmin, platformAdmin],
  );
  res.json(rows.map((r) => serializeDocRow(r)));
});

// GET /v1/docs/:slug — fetch one doc body. Looks at the caller's org first,
// then global. Respects visibility.
app.get('/v1/docs/:slug', authMiddleware, async (req, res) => {
  const role = await getOrgRole(req.auth!.userId, req.auth!.orgId);
  const isAdmin = isAdminRole(role);
  const platformAdmin = await isPlatformAdmin(req.auth!.userId);
  const { rows } = await adminPool.query(
    `SELECT * FROM docs
      WHERE slug = $1 AND (org_id = $2 OR org_id IS NULL)
      ORDER BY (org_id = $2) DESC
      LIMIT 1`,
    [req.params.slug, req.auth!.orgId],
  );
  const doc = rows[0];
  if (!doc) { res.status(404).json({ error: 'doc not found' }); return; }
  const canSee =
    doc.visibility === 'public' ||
    doc.visibility === 'internal' ||
    (doc.org_id === null ? platformAdmin : isAdmin);
  if (!canSee) { res.status(404).json({ error: 'doc not found' }); return; }
  res.json(serializeDocRow(doc, true));
});

// POST /v1/docs — create a doc. Per-org docs require org admin/owner; global
// docs require platform admin. Body: { slug, title, body_md?, category?,
// visibility?, scope?: 'org'|'global' }.
app.post('/v1/docs', authMiddleware, async (req, res) => {
  const { slug, title, body_md, category, visibility, scope } = req.body ?? {};
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    res.status(400).json({ error: 'valid slug required (lowercase, a-z0-9-)' }); return;
  }
  if (typeof title !== 'string' || !title) { res.status(400).json({ error: 'title required' }); return; }
  const vis = visibility ?? 'draft';
  if (!['draft', 'internal', 'public'].includes(vis)) { res.status(400).json({ error: 'invalid visibility' }); return; }
  const global = scope === 'global';
  const allowed = global
    ? await isPlatformAdmin(req.auth!.userId)
    : isAdminRole(await getOrgRole(req.auth!.userId, req.auth!.orgId));
  if (!allowed) { res.status(403).json({ error: global ? 'platform admin required' : 'org admin required' }); return; }
  try {
    const { rows } = await adminPool.query(
      `INSERT INTO docs (org_id, slug, title, body_md, category, visibility, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [global ? null : req.auth!.orgId, slug, title, body_md ?? '', category ?? null, vis, req.auth!.userId],
    );
    res.json(serializeDocRow(rows[0], true));
  } catch (e: any) {
    if (e?.code === '23505') { res.status(409).json({ error: 'a doc with that slug already exists in this scope' }); return; }
    throw e;
  }
});

// PATCH /v1/docs/:id — update fields, including visibility (this is "publish":
// set visibility='public'). Same role rules as create.
app.patch('/v1/docs/:id', authMiddleware, async (req, res) => {
  const { rows: found } = await adminPool.query(`SELECT * FROM docs WHERE id = $1`, [req.params.id]);
  const doc = found[0];
  if (!doc) { res.status(404).json({ error: 'doc not found' }); return; }
  const allowed = doc.org_id === null
    ? await isPlatformAdmin(req.auth!.userId)
    : (doc.org_id === req.auth!.orgId && isAdminRole(await getOrgRole(req.auth!.userId, req.auth!.orgId)));
  if (!allowed) { res.status(403).json({ error: 'not permitted' }); return; }

  const patch = req.body ?? {};
  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;
  for (const col of ['title', 'body_md', 'category', 'visibility'] as const) {
    if (patch[col] !== undefined) {
      if (col === 'visibility' && !['draft', 'internal', 'public'].includes(patch[col])) {
        res.status(400).json({ error: 'invalid visibility' }); return;
      }
      sets.push(`${col} = $${i++}`); params.push(patch[col]);
    }
  }
  if (!sets.length) { res.status(400).json({ error: 'no updatable fields' }); return; }
  sets.push(`updated_at = NOW()`);
  params.push(req.params.id);
  const { rows } = await adminPool.query(
    `UPDATE docs SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`, params,
  );
  res.json(serializeDocRow(rows[0], true));
});

// DELETE /v1/docs/:id — same role rules.
app.delete('/v1/docs/:id', authMiddleware, async (req, res) => {
  const { rows: found } = await adminPool.query(`SELECT * FROM docs WHERE id = $1`, [req.params.id]);
  const doc = found[0];
  if (!doc) { res.status(204).end(); return; }
  const allowed = doc.org_id === null
    ? await isPlatformAdmin(req.auth!.userId)
    : (doc.org_id === req.auth!.orgId && isAdminRole(await getOrgRole(req.auth!.userId, req.auth!.orgId)));
  if (!allowed) { res.status(403).json({ error: 'not permitted' }); return; }
  await adminPool.query(`DELETE FROM docs WHERE id = $1`, [req.params.id]);
  res.status(204).end();
});

// ---------------------------------------------------------------------------
// Helpers used by the read endpoints above. Kept at the bottom so the route
// definitions read top-down without forward-reference noise.
// ---------------------------------------------------------------------------

/**
 * Quote a Postgres identifier (role / table / column name) so we can safely
 * interpolate user / env-supplied values into DDL-style statements. Throws
 * on anything that doesn't look like a legal identifier — defence in depth
 * against environment-variable injection.
 */
function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`invalid identifier: ${name}`);
  }
  return `"${name}"`;
}

type Filters = [number | null, number | null, number | null, number | null, string | null];

/**
 * Read created_after/before, updated_after/before (epoch ms) and
 * metadata_filter from a query string or a body. Gives back a sentence when
 * metadata_filter is wrong: leaving out a filter would show too much.
 */
function readFilters(from: Record<string, unknown>): Filters | string {
  const ms = (name: string) => {
    const v = from[name];
    const n = typeof v === 'number' ? v : typeof v === 'string' && v ? Number(v) : NaN;
    return Number.isFinite(n) ? n / 1000 : null;
  };
  let filter = from.metadata_filter;
  if (typeof filter === 'string' && filter) {
    try { filter = JSON.parse(filter); } catch { return 'metadata_filter is not valid JSON'; }
  }
  if (filter != null && filter !== '' && (typeof filter !== 'object' || Array.isArray(filter))) return 'metadata_filter must be a JSON object';
  return [ms('created_after'), ms('created_before'), ms('updated_after'), ms('updated_before'), filter ? JSON.stringify(filter) : null];
}

/** The WHERE part for readFilters(). Its values are $n to $n+4. */
function filterSql(n: number): string {
  return `($${n}::float8 IS NULL OR m.created_at >= to_timestamp($${n}))
          AND ($${n + 1}::float8 IS NULL OR m.created_at <= to_timestamp($${n + 1}))
          AND ($${n + 2}::float8 IS NULL OR m.updated_at >= to_timestamp($${n + 2}))
          AND ($${n + 3}::float8 IS NULL OR m.updated_at <= to_timestamp($${n + 3}))
          AND ($${n + 4}::jsonb IS NULL OR m.metadata @> $${n + 4}::jsonb)`;
}

async function keywordSearch(c: PoolClient, query: string, namespace: string | null, tags: string[] | null, limit: number, offset: number, f: Filters) {
  const r = await c.query(
    `SELECT m.*, ns.name AS namespace_name,
            ts_rank_cd(content_tsv, plainto_tsquery('english', $1)) AS score
       FROM memories m
       JOIN namespaces ns ON ns.id = m.namespace_id
      WHERE content_tsv @@ plainto_tsquery('english', $1)
        AND ($2::text IS NULL OR ns.name = $2)
        AND ($3::text[] IS NULL OR m.tags && $3)
        AND ${filterSql(6)}
      ORDER BY score DESC, m.created_at DESC LIMIT $4 OFFSET $5`,
    [query, namespace, tags, limit, offset, ...f],
  );
  return r.rows;
}

/** Parse an unknown (string|string[]|undefined) query value into a clamped int. */
function clampInt(s: unknown, dflt: number, min: number, max: number): number {
  if (typeof s !== 'string') return dflt;
  const n = parseInt(s, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

/**
 * Reshape a memories+namespaces row into the JSON wire format the dashboard
 * expects. Centralised so list / get / search all return the same shape.
 */
function serializeMemoryRow(r: any) {
  return {
    id: r.id,
    namespace: r.namespace_name ?? r.namespace,
    content: r.content,
    tags: r.tags ?? [],
    source: r.source,
    source_ref: r.source_ref ?? undefined,
    metadata: r.metadata ?? undefined,
    media: r.media ?? [],
    score: r.score ?? undefined,
    created_at: +new Date(r.created_at),
    updated_at: +new Date(r.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Docs + role helpers
// ---------------------------------------------------------------------------

// Platform staff who may author GLOBAL product docs are the owners/admins of
// a designated org. Set MNUERON_PLATFORM_ORG_ID to that org's UUID. If unset,
// global-doc writes are disabled (returns false for everyone).
const PLATFORM_ORG_ID = process.env.MNUERON_PLATFORM_ORG_ID ?? '';

async function getOrgRole(userId: string, orgId: string): Promise<string | null> {
  const { rows } = await adminPool.query(
    `SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`,
    [orgId, userId],
  );
  return rows[0]?.role ?? null;
}

function isAdminRole(role: string | null): boolean {
  return role === 'owner' || role === 'admin';
}

async function isPlatformAdmin(userId: string): Promise<boolean> {
  if (!PLATFORM_ORG_ID) return false;
  return isAdminRole(await getOrgRole(userId, PLATFORM_ORG_ID));
}

function serializeDocRow(r: any, withBody = false) {
  return {
    id: r.id,
    org_id: r.org_id ?? null,
    scope: r.org_id ? 'org' : 'global',
    slug: r.slug,
    title: r.title,
    category: r.category ?? null,
    visibility: r.visibility,
    ...(withBody ? { body_md: r.body_md ?? '' } : {}),
    created_by: r.created_by ?? null,
    created_at: +new Date(r.created_at),
    updated_at: +new Date(r.updated_at),
  };
}

// ---------------------------------------------------------------------------
// S3 presigned GET (SigV4) — dependency-free, using only node:crypto.
// Returns null when creds aren't configured so the caller can fall back to a
// cached public URL. Configure with:
//   MNUERON_S3_ACCESS_KEY, MNUERON_S3_SECRET_KEY, MNUERON_S3_REGION (default)
//   MNUERON_S3_SESSION_TOKEN (optional, for temporary creds)
//   MNUERON_MEDIA_URL_TTL    (seconds, default 300)
// ref shape: { kind:'s3', bucket, key, region? }
// ---------------------------------------------------------------------------
function presignS3Get(ref: { bucket?: string; key?: string; region?: string }):
  { url: string; expires_at: string } | null {
  const accessKey = process.env.MNUERON_S3_ACCESS_KEY;
  const secretKey = process.env.MNUERON_S3_SECRET_KEY;
  if (!accessKey || !secretKey) return null;
  if (!ref.bucket || !ref.key) return null;

  const region = ref.region ?? process.env.MNUERON_S3_REGION ?? 'us-east-1';
  const sessionToken = process.env.MNUERON_S3_SESSION_TOKEN;
  const ttl = clampInt(process.env.MNUERON_MEDIA_URL_TTL, 300, 1, 604800);

  const host = `${ref.bucket}.s3.${region}.amazonaws.com`;
  // Encode each path segment but keep the slashes.
  const canonicalUri = '/' + ref.key.split('/').map(encodeRfc3986).join('/');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${region}/s3/aws4_request`;

  const q: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKey}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttl),
    'X-Amz-SignedHeaders': 'host',
  };
  if (sessionToken) q['X-Amz-Security-Token'] = sessionToken;

  const canonicalQuery = Object.keys(q).sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(q[k])}`).join('&');
  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    'GET', canonicalUri, canonicalQuery, canonicalHeaders, 'host', 'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256', amzDate, scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');

  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmac(kSigning, stringToSign).toString('hex');

  const url = `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  const expires_at = new Date(now.getTime() + ttl * 1000).toISOString();
  return { url, expires_at };
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

// RFC-3986 encoding (encodeURIComponent leaves !*'() unescaped).
function encodeRfc3986(s: string): string {
  return encodeURIComponent(s).replace(
    /[!*'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

// ---------------------------------------------------------------------------
// Global safety nets — a single failed query must not crash the whole
// process. In dev this is annoying (the Next dev server gets killed via
// concurrently --kill-others-on-fail); in prod it's a partial outage.
// ---------------------------------------------------------------------------

// Gets what every route above throws, async ones included (see the top).
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) { next(err); return; }
  if (err?.code === '22P02') { res.status(404).json({ error: 'not found' }); return; } // an id that isn't an id
  if (err?.status >= 400 && err?.status < 500) { res.status(err.status).json({ error: err.type ?? 'bad request' }); return; }
  // The details can name tables and hosts: keep them in our own log.
  console.error(`[mnueron] ${req.method} ${req.path}:`, err?.message ?? err);
  res.status(500).json({ error: 'something went wrong' });
});

process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[mnueron] unhandledRejection:', reason);
});
process.on('uncaughtException', (err) => {
  // eslint-disable-next-line no-console
  console.error('[mnueron] uncaughtException:', err);
});

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`mnueron-server listening on :${PORT}`);
  // eslint-disable-next-line no-console
  console.log(`mnueron-server using role: ${APP_ROLE}`);
});
