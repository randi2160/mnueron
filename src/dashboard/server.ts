/**
 * mnueron dashboard — tiny localhost HTTP server.
 *
 * - Zero new dependencies: uses Node's built-in `http`.
 * - Reads/writes through the same Provider interface the MCP server uses,
 *   so local and hosted modes both work.
 * - Serves a single static HTML page from ../../dashboard/index.html
 *   (path resolves relative to the compiled file in dist/dashboard/server.js).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { Provider } from '../store/provider.js';
import { getSavingsSummary, type Window as SavingsWindow } from '../savings/summary.js';
import { DEFAULT_MODEL_ID } from '../savings/pricing.js';
import type { LocalProvider } from '../store/local.js';
import { importClaudeExport } from '../import/claude.js';
import { importOpenAIExport } from '../import/openai.js';
import { probeClaudeCowork, importFromCoworkSession } from '../import/claude_cowork.js';
import type { SaveMemoryInput } from '../store/provider.js';

const HERE = dirname(fileURLToPath(import.meta.url));
// dist/dashboard/server.js → ../../dashboard
const STATIC_DIR = join(HERE, '..', '..', 'dashboard');

export interface DashboardHandle {
  url: string;
  close: () => Promise<void>;
}

export async function startDashboard(
  provider: Provider,
  port = 3122,
  host = '127.0.0.1',
): Promise<DashboardHandle> {
  const server = createServer(async (req, res) => {
    try {
      await route(provider, req, res);
    } catch (e: any) {
      sendJson(res, 500, { error: e?.message ?? String(e) });
    }
  });
  // Lift Node's default 10-listener cap. Keep-alive connections from the
  // dashboard tab + the extension polling can easily exceed 10 concurrent
  // close-listeners, which is fine — they're cleaned up per-connection.
  server.setMaxListeners(0);

  return new Promise<DashboardHandle>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const url = `http://${host}:${port}`;
      resolve({
        url,
        close: () => new Promise<void>(r => server.close(() => r())),
      });
    });
  });
}

async function route(p: Provider, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  // ─── Who may ask ─────────────────────────────────────────────────────────
  // There is no login here, and every website can send requests to this
  // computer. So answer only this dashboard, browser extensions, and programs
  // (which send no Origin).
  if (!isLocalHost(req.headers.host) || !isAllowedOrigin(req.headers.origin, req.headers.host)) {
    return sendJson(res, 403, { error: 'This address only answers the mnueron dashboard, extension and tools.' });
  }
  setCors(res, req.headers.origin);
  if (method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  // ─── Static ──────────────────────────────────────────────────────────────
  if (method === 'GET' && (path === '/' || path === '/index.html')) {
    return sendFile(res, join(STATIC_DIR, 'index.html'), 'text/html; charset=utf-8');
  }

  // ─── API ─────────────────────────────────────────────────────────────────
  if (method === 'GET' && path === '/api/health') {
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && path === '/api/namespaces') {
    return sendJson(res, 200, await p.namespaces());
  }

  if (method === 'GET' && path === '/api/stats') {
    const ns = await p.namespaces();
    const total = ns.reduce((s, n) => s + n.count, 0);
    const latest = ns.length ? Math.max(...ns.map(n => n.last_updated || 0)) : 0;
    return sendJson(res, 200, { total, namespaces: ns.length, latest });
  }

  // ── v0.6 — recall savings dashboard ────────────────────────────────────
  // GET /api/savings/summary?window=day|week|month|all&model=<id>
  // Aggregates the recall_events table populated by LocalProvider.search().
  // Returns the shape the React savings widget consumes.
  if (method === 'GET' && path === '/api/savings/summary') {
    const win = (url.searchParams.get('window') as SavingsWindow | null) ?? 'month';
    const model = url.searchParams.get('model') ?? DEFAULT_MODEL_ID;
    // The dashboard server only runs against LocalProvider — get the raw
    // SQLite handle off it for the aggregation queries.
    const lp = p as LocalProvider & { db?: unknown };
    const db = (lp as unknown as { db: import('better-sqlite3').Database }).db;
    if (!db) {
      return sendJson(res, 200, {
        window: win,
        recalls_count: 0,
        tokens_returned: 0,
        tokens_baseline_capped: 0,
        tokens_saved: 0,
        dollars_saved: 0,
        ide_crashes_avoided: 0,
        default_model_id: model,
        trend: [],
        top_saves: [],
      });
    }
    return sendJson(res, 200, getSavingsSummary(db, win, model));
  }

  if (method === 'GET' && path === '/api/memories') {
    const namespace = url.searchParams.get('namespace') || undefined;
    const q = (url.searchParams.get('q') || '').trim();
    const limit = clampInt(url.searchParams.get('limit'), 50, 1, 500);
    const offset = clampInt(url.searchParams.get('offset'), 0, 0, 100_000);
    // v0.2.1 — date filters (epoch ms)
    const created_after  = parseEpochMs(url.searchParams.get('created_after'));
    const created_before = parseEpochMs(url.searchParams.get('created_before'));
    const updated_after  = parseEpochMs(url.searchParams.get('updated_after'));
    const updated_before = parseEpochMs(url.searchParams.get('updated_before'));
    // v0.2.4 — metadata containment via URL-encoded JSON
    const rawFilter = url.searchParams.get('metadata_filter');
    const metadata_filter = parseJsonObject(rawFilter);
    // Going on without a filter that was asked for would show too much.
    if (rawFilter && !metadata_filter) return sendJson(res, 400, { error: 'metadata_filter must be a JSON object' });

    const filters = {
      namespace, created_after, created_before, updated_after, updated_before, metadata_filter,
    };
    if (q) {
      return sendJson(res, 200, await p.search({ query: q, k: limit, ...filters }));
    }
    return sendJson(res, 200, await p.list({ limit, offset, ...filters }));
  }

  // v0.2.3 — bulk search
  if (method === 'POST' && path === '/api/memories/search/bulk') {
    const body = await readBody(req);
    let parsed: any;
    try { parsed = JSON.parse(body); }
    catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
    const queries = Array.isArray(parsed.queries)
      ? parsed.queries.filter((q: unknown): q is string => typeof q === 'string' && q.trim().length > 0)
      : [];
    if (queries.length === 0) {
      return sendJson(res, 400, { error: 'queries[] required (non-empty strings)' });
    }
    if (typeof (p as any).bulkSearch !== 'function') {
      return sendJson(res, 501, { error: 'provider does not support bulkSearch' });
    }
    const out = await (p as any).bulkSearch({
      queries,
      namespace: parsed.namespace,
      k: clampInt(parsed.k, 5, 1, 50),
      metadata_filter:
        parsed.metadata_filter && typeof parsed.metadata_filter === 'object'
          ? parsed.metadata_filter
          : undefined,
      created_after:
        typeof parsed.created_after === 'number' ? parsed.created_after : undefined,
      created_before:
        typeof parsed.created_before === 'number' ? parsed.created_before : undefined,
    });
    return sendJson(res, 200, { results: out });
  }

  if (method === 'POST' && path === '/api/memories') {
    // Direct memory creation. Used by the Chrome extension to push captured
    // chats. Accepts the same shape as SaveMemoryInput.
    const body = await readBody(req);
    let parsed: any;
    try { parsed = JSON.parse(body); }
    catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
    const content = String(parsed.content ?? '');
    if (!content) return sendJson(res, 400, { error: 'content is required' });
    const saved = await p.save({
      content,
      namespace: parsed.namespace || undefined,
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
      source: parsed.source || 'extension',
      source_ref: parsed.source_ref || undefined,
      metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : undefined,
    });
    return sendJson(res, 201, saved);
  }

  if (path.startsWith('/api/memories/')) {
    const id = decodeURIComponent(path.slice('/api/memories/'.length));
    if (!id) return sendJson(res, 400, { error: 'missing id' });
    if (method === 'GET') {
      const mem = await p.get(id);
      if (!mem) return sendJson(res, 404, { error: 'not found' });
      return sendJson(res, 200, mem);
    }
    if (method === 'PATCH') {
      // v0.2.2 — partial update with metadata.history audit trail
      if (typeof (p as any).update !== 'function') {
        return sendJson(res, 501, { error: 'provider does not support update' });
      }
      const body = await readBody(req);
      let patch: any;
      try { patch = JSON.parse(body); }
      catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
      const updated = await (p as any).update(id, {
        content:   typeof patch.content   === 'string' ? patch.content   : undefined,
        namespace: typeof patch.namespace === 'string' ? patch.namespace : undefined,
        tags:      Array.isArray(patch.tags) ? patch.tags.map(String) : undefined,
        metadata:  patch.metadata && typeof patch.metadata === 'object' ? patch.metadata : undefined,
      });
      if (!updated) return sendJson(res, 404, { error: 'not found' });
      return sendJson(res, 200, updated);
    }
    if (method === 'DELETE') {
      const ok = await p.delete(id);
      return sendJson(res, ok ? 200 : 404, { deleted: ok });
    }
  }

  // ─── threads ─────────────────────────────────────────────────────────────
  // A "thread" is a group of memories sharing a parent_ref in metadata.
  // The dashboard groups chunks back into conversations for display.
  //
  // GET /api/threads?namespace=&limit=&offset=
  //   list of { parent_ref, namespace, count, first_at, last_at, sample_title }
  //
  // GET /api/threads/<parent_ref>
  //   all chunks of one thread, ordered by chunk_index then created_at
  if (method === 'GET' && path === '/api/threads') {
    const namespace = url.searchParams.get('namespace') || undefined;
    const limit = clampInt(url.searchParams.get('limit'), 100, 1, 500);
    const offset = clampInt(url.searchParams.get('offset'), 0, 0, 100000);
    const anyP = p as any;
    if (typeof anyP.listThreads !== 'function') {
      return sendJson(res, 501, { error: 'threads only supported on local provider for now' });
    }
    return sendJson(res, 200, anyP.listThreads({ namespace, limit, offset }));
  }
  if (method === 'GET' && path.startsWith('/api/threads/')) {
    const ref = decodeURIComponent(path.slice('/api/threads/'.length));
    if (!ref) return sendJson(res, 400, { error: 'missing parent_ref' });
    const anyP = p as any;
    if (typeof anyP.findThread !== 'function') {
      return sendJson(res, 501, { error: 'threads only supported on local provider for now' });
    }
    return sendJson(res, 200, { parent_ref: ref, chunks: anyP.findThread(ref) });
  }

  if (method === 'POST' && path === '/api/import') {
    const body = await readBody(req);
    let parsed: any;
    try { parsed = JSON.parse(body); }
    catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
    const fileContent = String(parsed.content ?? '');
    const namespace = String(parsed.namespace || 'imported');
    let format = String(parsed.format || 'auto');
    if (!fileContent) return sendJson(res, 400, { error: 'missing file content' });
    if (format === 'auto') {
      if (fileContent.includes('"chat_messages"')) format = 'claude';
      else if (fileContent.includes('"mapping"')) format = 'openai';
      else format = 'claude';
    }
    // Importers expect a file path. Stash to temp, import, clean up.
    const tmp = join(tmpdir(), `mnueron-import-${randomUUID()}.json`);
    try {
      await writeFile(tmp, fileContent, 'utf8');
      const items = format === 'claude'
        ? await importClaudeExport(tmp, namespace)
        : await importOpenAIExport(tmp, namespace);
      const result = await p.bulkSave(items);
      return sendJson(res, 200, { ...result, format, namespace, parsed: items.length });
    } catch (e: any) {
      return sendJson(res, 500, { error: e?.message ?? String(e) });
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  // GET /api/import/claude-cowork  — probe only (no save)
  if (method === 'GET' && path === '/api/import/claude-cowork') {
    const probe = probeClaudeCowork();
    return sendJson(res, 200, {
      found: probe.found,
      scanned_roots: probe.scannedRoots,
      paths_attempted: probe.pathsAttempted,
      hints: probe.hints,
      sessions: probe.sessions.map((s) => ({
        session_id: s.sessionId,
        title: s.title ?? null,
        cwd: s.cwd,
        message_count: s.messageCount,
        size_bytes: s.sizeBytes,
        mtime_ms: s.mtimeMs,
      })),
    });
  }

  // POST /api/import/claude-cowork  — run the import
  //   body (all optional): { namespace?: string, limit?: number, dry_run?: boolean }
  if (method === 'POST' && path === '/api/import/claude-cowork') {
    const body = await readBody(req);
    let parsed: any = {};
    if (body.trim()) {
      try { parsed = JSON.parse(body); }
      catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
    }
    const ns = typeof parsed.namespace === 'string' && parsed.namespace ? parsed.namespace : 'claude-cowork';
    const limit = typeof parsed.limit === 'number' ? Math.max(1, Math.floor(parsed.limit)) : undefined;
    const dryRun = Boolean(parsed.dry_run);

    const probe = probeClaudeCowork();
    if (!probe.found || probe.sessions.length === 0) {
      return sendJson(res, 200, {
        saved: 0,
        errors: 0,
        total_sessions: 0,
        parsed: 0,
        empty: 0,
        namespace: ns,
        scanned_roots: probe.scannedRoots,
        hints: probe.hints,
      });
    }
    const targets = limit ? probe.sessions.slice(0, limit) : probe.sessions;
    const items: SaveMemoryInput[] = [];
    let parseErrors = 0;
    let empty = 0;
    for (const s of targets) {
      try {
        const sessionItems = importFromCoworkSession(s.filePath, ns, {
          sessionId: s.sessionId,
          title: s.title,
          cwd: s.cwd,
        });
        if (sessionItems.length === 0) empty++;
        else items.push(...sessionItems);
      } catch {
        parseErrors++;
      }
    }
    if (dryRun) {
      return sendJson(res, 200, {
        dry_run: true,
        would_import: items.length,
        empty,
        parse_errors: parseErrors,
        total_sessions: probe.sessions.length,
        namespace: ns,
        scanned_roots: probe.scannedRoots,
      });
    }
    try {
      const result = await p.bulkSave(items);
      return sendJson(res, 200, {
        ...result,
        parsed: items.length,
        empty,
        parse_errors: parseErrors,
        total_sessions: probe.sessions.length,
        namespace: ns,
        scanned_roots: probe.scannedRoots,
      });
    } catch (e: any) {
      return sendJson(res, 500, { error: e?.message ?? String(e) });
    }
  }

  return sendJson(res, 404, { error: 'not found', path });
}

// ─── helpers ───────────────────────────────────────────────────────────────
const EXTENSION = /^(?:chrome|moz|safari-web)-extension:\/\/[\w-]+$/;

/** The name the caller used for us. Another name means a website made its own name point here. */
function isLocalHost(host: string | undefined): boolean {
  const name = (host ?? '').replace(/:\d+$/, '').toLowerCase();
  return ['localhost', '127.0.0.1', '[::1]'].includes(name) || listEnv('MNUERON_DASHBOARD_HOSTS').includes(name);
}

function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  return origin === `http://${host}` || EXTENSION.test(origin) || listEnv('MNUERON_DASHBOARD_ORIGINS').includes(origin);
}

function listEnv(name: string): string[] {
  return (process.env[name] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
}

function setCors(res: ServerResponse, origin: string | undefined) {
  res.setHeader('Vary', 'Origin');
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function sendFile(res: ServerResponse, file: string, mime: string) {
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function clampInt(s: string | null, dflt: number, min: number, max: number): number {
  if (s == null) return dflt;
  const n = parseInt(s, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

/** Parse a single epoch-ms query value, or null when missing/invalid. */
function parseEpochMs(s: string | null): number | undefined {
  if (s == null || s === '') return undefined;
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Parse a URL-encoded JSON object query parameter (used for metadata_filter).
 * Returns undefined when missing or invalid — silently fails closed so a
 * bad client param doesn't 500 the whole list endpoint.
 */
function parseJsonObject(s: string | null): Record<string, unknown> | undefined {
  if (s == null || s === '') return undefined;
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch { /* swallow */ }
  return undefined;
}
