/**
 * mnueron extension — background service worker.
 *
 * Responsibilities:
 *   - Settings storage (default URL, hosted URL, hosted token, auto-capture).
 *   - Talk to mnueron backend (local at http://localhost:3122 by default,
 *     optionally a hosted URL with bearer token).
 *   - Mediate between popup and content scripts: popup asks "capture current
 *     chat"; we ask the active tab's content script to scrape; we POST to mnueron.
 *
 * MV3 service workers can be terminated at any moment. Do not keep important
 * state in module-level variables; persist to chrome.storage instead.
 */

import { mayAsk, readSettings, settingsFor, wait, writeSettings } from './lib/platform.js';

const DEFAULTS = Object.freeze({
  local_url: 'http://localhost:3122',
  // Default the hosted URL to the canonical mnueron.com so users don't have
  // to type it. They can still override in the options page if self-hosting.
  hosted_url: 'https://www.mnueron.com',
  hosted_token: '',
  auto_capture: false,
  // Ambient context: search mnueron as the user types and surface relevant
  // past memories in a small floating pill. Off by default because it
  // changes the page UX without asking; user enables in options.
  ambient_context: false,
  // Optional namespace scope for ambient searches. Empty = search all.
  // User can scope to a specific namespace (e.g., "web-claude") in options.
  ambient_namespace: '',
  namespace_prefix: 'web',     // memories saved as `${prefix}-${site}` namespace
  prefer_hosted: false,        // if true, use hosted_url (with token); else local
  notifications: true,
});

async function getSettings() {
  return readSettings(DEFAULTS);
}

async function setSettings(patch) {
  await writeSettings(patch);
}

// ─── HTTP client ───────────────────────────────────────────────────────────
/**
 * Resolve the current backend URL + bearer token from settings.
 *
 * In Hosted mode we ALWAYS use the canonical mnueron.com URL even if the
 * user's settings somehow have hosted_url cleared. That way the "Hosted"
 * toggle never silently falls back to localhost — a class of bug we hit
 * when the popup said "Hosted" but requests still went to 127.0.0.1.
 */
async function backendBase() {
  const s = await getSettings();
  if (s.prefer_hosted) {
    return { url: canonicalHosted(s.hosted_url), token: s.hosted_token || '', hosted: true };
  }
  return {
    url: (s.local_url || 'http://localhost:3122').replace(/\/$/, ''),
    token: '',
    hosted: false,
  };
}

/**
 * mnueron.com redirects to www.mnueron.com. Browsers drop the Authorization
 * header when a redirect changes host, so the save would arrive without a
 * token and be refused. Always talk to www directly.
 */
export function canonicalHosted(raw) {
  const url = (raw || 'https://www.mnueron.com').trim().replace(/\/+$/, '');
  return url.replace(/^https?:\/\/mnueron\.com(?=$|[/:])/i, 'https://www.mnueron.com');
}

/** Turn a failed request into something the user can act on. */
export function explainFailure(status, body, hosted) {
  if (status === 401) {
    return hosted
      ? 'Your mnueron token is missing or no longer valid. Create one at mnueron.com > Account settings > API Tokens and paste it in the extension options.'
      : 'The local mnueron server refused the request.';
  }
  if (status === 402 || status === 413 || status === 429) {
    return body?.message || body?.error || `${status}`;
  }
  return body?.message || body?.error || `mnueron answered with error ${status}`;
}

async function apiFetch(path, opts = {}) {
  const { url, token, hosted } = await backendBase();
  if (hosted && !token && path !== '/api/health') {
    throw new Error(explainFailure(401, null, true));
  }
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let r;
  try {
    r = await fetch(url + path, { ...opts, headers });
    // Importing many chats runs into the limit of 60 saves a minute. The
    // server says how long to wait and has saved nothing yet, so ask again.
    for (let again = 0; r.status === 429 && again < 2; again++) {
      await wait(Math.min(Number(r.headers?.get('retry-after')) || 5, 65) * 1000);
      r = await fetch(url + path, { ...opts, headers });
    }
  } catch {
    throw new Error(
      hosted
        ? `Can't reach ${url}. Check your internet connection.`
        : `Can't reach mnueron on this computer (${url}). Start it with "mnueron dashboard", or open the extension options > Connection, tick "Use hosted backend instead of local", then click Save changes on the General page.`,
    );
  }
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    const err = new Error(explainFailure(r.status, body, hosted));
    err.status = r.status;
    throw err;
  }
  return r.json();
}

async function ping() {
  try {
    const r = await apiFetch('/api/health');
    if (!r.ok) return { ok: false, error: 'not reachable' };
    // /api/health needs no login, so it can't tell whether saving will work.
    // Make one request that does need it.
    await apiFetch('/api/namespaces');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function saveMemory({ content, namespace, tags, source, source_ref, metadata }) {
  return apiFetch('/api/memories', {
    method: 'POST',
    body: JSON.stringify({ content, namespace, tags, source, source_ref, metadata }),
  });
}

/**
 * Search memories for a free-text query, optionally scoped to a namespace.
 * Returns the top-k matches. Hosted mode: hits mnueron.com BM25/semantic
 * search. Local mode: hits the local dashboard server's same endpoint.
 *
 * Used by the popup's Recall panel and by ambient.js. If namespace is not
 * supplied explicitly we fall back to settings.ambient_namespace, so the
 * ambient feature respects the user's scope choice without each caller
 * having to pass it.
 */
async function recallMemories({ q, namespace, k = 5 }) {
  if (!q || !q.trim()) return [];
  const params = new URLSearchParams();
  params.set('q', q.trim());
  if (!namespace) {
    const s = await getSettings();
    if (s.ambient_namespace) namespace = s.ambient_namespace;
  }
  if (namespace) params.set('namespace', namespace);
  params.set('limit', String(k));
  return apiFetch(`/api/memories?${params.toString()}`);
}

/**
 * Unified recall — calls /api/recall/unified which returns BOTH memories
 * AND matching runbooks (procedural memories) in one round trip. Falls
 * back to the legacy /api/memories search if the backend doesn't have
 * the unified endpoint (older self-hosted setups), so the popup and
 * ambient never end up empty just because the server is older.
 *
 * Response shape (new endpoint):
 *   { memories: Memory[], procedurals: Procedural[], query }
 *
 * Response shape (fallback to legacy):
 *   { memories: Memory[], procedurals: [] }   ← we synthesise the
 *                                              procedurals field as []
 *                                              so callers can rely on it
 */
async function recallUnified({ q, namespace, k = 5 }) {
  if (!q || !q.trim()) return { memories: [], procedurals: [] };
  const params = new URLSearchParams();
  params.set('q', q.trim());
  if (!namespace) {
    const s = await getSettings();
    if (s.ambient_namespace) namespace = s.ambient_namespace;
  }
  if (namespace) params.set('namespace', namespace);
  params.set('limit', String(k));

  try {
    const res = await apiFetch(`/api/recall/unified?${params.toString()}`);
    return {
      memories: Array.isArray(res?.memories) ? res.memories : [],
      procedurals: Array.isArray(res?.procedurals) ? res.procedurals : [],
    };
  } catch (e) {
    // Old backend (404 on /api/recall/unified)? Fall back to legacy
    // search so the user still gets memory results, just no runbooks.
    // Any other error is genuinely a failure — re-throw so the popup
    // surfaces it.
    const msg = e?.message || '';
    if (e?.status === 404 || /not found/i.test(msg)) {
      console.warn('[mnueron] /api/recall/unified 404 — falling back to legacy recall');
      const memories = await recallMemories({ q, namespace, k });
      return { memories: Array.isArray(memories) ? memories : [], procedurals: [] };
    }
    throw e;
  }
}

/**
 * List the user's distinct namespaces. Used by the options page to
 * populate the "Search scope" dropdown so they can pick from real
 * existing namespaces instead of guessing names.
 */
async function listNamespaces() {
  try {
    return await apiFetch('/api/namespaces');
  } catch {
    return [];
  }
}

// ─── Site detection from URL ───────────────────────────────────────────────
function detectSite(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.hostname === 'claude.ai') return 'claude';
    if (u.hostname === 'chatgpt.com' || u.hostname === 'chat.openai.com') return 'chatgpt';
    if (u.hostname === 'gemini.google.com') return 'gemini';
  } catch {}
  return null;
}

// ─── Format messages into a markdown transcript ────────────────────────────
function renderTranscript(chat) {
  const parts = [];
  if (chat.title) parts.push(`# ${chat.title}`);
  if (chat.url) parts.push(`Source: ${chat.url}`);
  if (chat.captured_at) parts.push(`(captured ${new Date(chat.captured_at).toISOString()})`);
  parts.push('');
  for (const m of chat.messages || []) {
    const who =
      m.role === 'assistant' ? 'Assistant' :
      m.role === 'user'      ? 'User'      :
      (m.role || 'Unknown');
    parts.push(`**${who}:** ${m.content || ''}`);
    parts.push('');
  }
  return parts.join('\n').trim();
}

// Render a Claude API conversation object (different shape than the DOM scraper output).
//
// IMPORTANT: when an assistant message contributes no extractable text we
// EMIT A PLACEHOLDER rather than silently skip it. Silent skips mean the
// stored memory looks like a one-sided user soliloquy, which is what the
// May 2026 capture-only-user-messages bug looked like.
function renderClaudeApiConv(conv) {
  const parts = [];
  if (conv.name) parts.push(`# ${conv.name}`);
  if (conv.created_at) parts.push(`Created: ${new Date(conv.created_at).toISOString()}`);
  if (conv.updated_at) parts.push(`Updated: ${new Date(conv.updated_at).toISOString()}`);
  parts.push('');
  for (const m of conv.chat_messages || []) {
    const who =
      m.sender === 'assistant' ? 'Claude' :
      m.sender === 'human'     ? 'User'   :
      (m.sender || 'Unknown');
    const text = extractApiMessageText(m);
    if (!text.trim()) {
      // Visible placeholder so missing extraction can't go unnoticed.
      console.warn(
        `[mnueron/backfill] message ${m.uuid || ''} (${who}) extracted no text. Keys present:`,
        Object.keys(m || {}),
      );
      parts.push(`**${who}:** _(mnueron could not extract text from this message — please open an issue at github.com/randi2160/mnueron with the chat UUID ${m.uuid || 'unknown'})_`);
      parts.push('');
      continue;
    }
    parts.push(`**${who}:** ${text}`);
    parts.push('');
  }
  return parts.join('\n').trim();
}

/**
 * Pull readable text out of a Claude API message regardless of which
 * schema variant it's using. Claude's API has rotated through at least
 * four shapes since launch; we try each in turn:
 *
 *   1. msg.text                       — legacy plain string
 *   2. msg.content as array of blocks — current default. Each block can be:
 *        { type: "text",        text: "..." }
 *        { type: "thinking",    thinking: "..." }
 *        { type: "tool_use",    name, input }
 *        { type: "tool_result", content }
 *   3. msg.parts                      — alt field name seen in some exports
 *   4. msg.content as plain string    — older single-string content
 *
 * Returns "" if nothing extractable. The caller logs + placeholders that
 * case so we never silently drop a message.
 */
function extractApiMessageText(msg) {
  if (!msg || typeof msg !== 'object') return '';

  // 1. top-level text string
  if (typeof msg.text === 'string' && msg.text.trim()) return msg.text;

  // 2. content array of blocks
  if (Array.isArray(msg.content)) {
    const out = [];
    for (const p of msg.content) {
      if (p == null) continue;
      if (typeof p === 'string') { out.push(p); continue; }
      // Plain text block — preferred
      if (typeof p.text === 'string' && p.text) { out.push(p.text); continue; }
      // Extended thinking block — keep it, marked so user knows what it was
      if (typeof p.thinking === 'string' && p.thinking) {
        out.push(`[thinking] ${p.thinking}`);
        continue;
      }
      // Tool invocation — preserve so the conversation makes sense in context
      if (p.type === 'tool_use' && p.name) {
        const args = typeof p.input === 'object'
          ? JSON.stringify(p.input).slice(0, 500)
          : String(p.input ?? '');
        out.push(`[tool_use: ${p.name}] ${args}`);
        continue;
      }
      if (p.type === 'tool_result') {
        const body = typeof p.content === 'string'
          ? p.content
          : (Array.isArray(p.content)
              ? p.content.map(x => x?.text || '').filter(Boolean).join('\n')
              : JSON.stringify(p.content ?? ''));
        if (body) out.push(`[tool_result] ${body.slice(0, 1000)}`);
        continue;
      }
      // Unknown block type — try the most-common text field names anyway
      const fallback = p.text || p.content || p.value;
      if (typeof fallback === 'string' && fallback) out.push(fallback);
    }
    if (out.length) return out.join('\n');
  }

  // 3. legacy `parts` field
  if (Array.isArray(msg.parts)) {
    const out = msg.parts
      .map(p => (typeof p === 'string') ? p : (p?.text || p?.content || ''))
      .filter(Boolean)
      .join('\n');
    if (out) return out;
  }

  // 4. content as a single string (oldest shape, still seen in some exports)
  if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;

  return '';
}

/** Messages from a Claude API conversation, in the scraper's shape. */
export function messagesFromApi(conv) {
  return (conv?.chat_messages || [])
    .map((m) => ({
      role: m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : 'unknown',
      content: extractApiMessageText(m).trim(),
    }))
    .filter((m) => m.content);
}

// The server refuses a single memory over 256K characters. Stay well under.
const MAX_PART = 200_000;

/** Split a long transcript into parts, at a line break where possible. */
export function splitTranscript(text, max = MAX_PART) {
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n**', max);
    if (cut < max / 2) cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Save a transcript as one memory, or as numbered parts if it's very long. */
async function saveTranscript(content, base) {
  const parts = splitTranscript(content);
  let first;
  for (let i = 0; i < parts.length; i++) {
    const many = parts.length > 1;
    const saved = await saveMemory({
      ...base,
      content: many ? `(part ${i + 1} of ${parts.length})\n\n${parts[i]}` : parts[i],
      metadata: many
        ? { ...base.metadata, parent_ref: base.source_ref, chunk_index: i, chunk_count: parts.length }
        : base.metadata,
    }).catch((e) => {
      throw new Error(i > 0 ? `Saved ${i} of ${parts.length} parts, then: ${e.message}` : e.message);
    });
    first ??= saved;
  }
  return { id: first.id, parts: parts.length };
}

// ─── Save only what's new ──────────────────────────────────────────────────
// Saving a chat again (by hand or automatically) sends only the messages
// added or changed since last time, so a growing chat isn't stored over and
// over. We remember a fingerprint per message, per chat and per account.
const MAX_REMEMBERED = 300;
const saving = new Map();   // one save at a time per chat

/** A chat's address without ?query or #hash. */
function chatRef(url) {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url; }
}

async function fingerprint(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function saveNewMessages(chat, base) {
  const { url, token } = await backendBase();
  const key = `saved_${await fingerprint(`${url}|${token}|${base.source_ref}`)}`;
  const run = (saving.get(key) ?? Promise.resolve()).catch(() => {}).then(() => saveUnderKey(key, chat, base));
  saving.set(key, run);
  try { return await run; } finally { if (saving.get(key) === run) saving.delete(key); }
}

async function saveUnderKey(key, chat, base) {
  let before = (await chrome.storage.local.get(key))[key] ?? null;
  if (before) {
    // Deleted from mnueron since? Then save the whole chat again.
    try { await apiFetch(`/api/memories/${encodeURIComponent(before.id)}`); }
    catch (e) { if (e.status === 404) before = null; else throw e; }
  }
  const marks = await Promise.all(chat.messages.map((m) => fingerprint(`${m.role}|${m.content}`)));
  let from = 0;
  while (before && from < marks.length && marks[from] === before.marks[from]) from++;
  if (from === marks.length) return { id: before.id, parts: 0, new_count: 0 };

  const title = from > 0 ? `${chat.title || 'Chat'} (continued from message ${from + 1})` : chat.title;
  const saved = await saveTranscript(renderTranscript({ ...chat, title, messages: chat.messages.slice(from) }), {
    ...base,
    metadata: {
      title: chat.title,
      message_count: chat.messages.length,
      first_message: from + 1,
      captured_at: chat.captured_at || Date.now(),
    },
  });
  await chrome.storage.local.set({ [key]: { id: before?.id ?? saved.id, marks, at: Date.now() } });
  await forgetOldest();
  return { ...saved, new_count: marks.length - from };
}

async function forgetOldest() {
  const all = Object.entries(await chrome.storage.local.get(null)).filter(([k]) => k.startsWith('saved_'));
  if (all.length <= MAX_REMEMBERED) return;
  all.sort((a, b) => a[1].at - b[1].at);
  await chrome.storage.local.remove(all.slice(0, all.length - MAX_REMEMBERED).map(([k]) => k));
}

// ─── Capture flow ──────────────────────────────────────────────────────────
async function captureFromTab(tabId, tabUrl) {
  const site = detectSite(tabUrl);
  if (!site) throw new Error('Not a supported chat site.');

  // Ask the content script to scrape the page
  let chat;
  try {
    chat = await chrome.tabs.sendMessage(tabId, { type: 'mnueron:scrape' });
  } catch (e) {
    throw new Error('mnueron was updated. Reload this page (F5), then save again.');
  }
  // claude.ai can hand us the conversation itself; no page reading needed.
  const fromApi = chat?.conversation ? messagesFromApi(chat.conversation) : [];
  if (fromApi.length > 0) {
    chat = { ...chat, title: chat.conversation.name || chat.title, messages: fromApi };
  }
  const direct = fromApi.length > 0 || !!chat?.direct;
  if (!chat || !chat.messages || chat.messages.length === 0) {
    const v = chrome.runtime.getManifest?.().version ?? '';
    throw new Error(`No messages found on this ${site} page${chat?.why ? ` (${chat.why})` : ''}. Open the chat itself, reload (F5) and try again. v${v}`);
  }

  // Quality gate — refuse to save when the page reader grabbed just a title
  // or couldn't tell who said what. Skipped when the text came from the
  // conversation itself: a short chat is fine.
  if (!direct) {
    if (!chat.messages.some((m) => (m.content || '').trim().length >= 30)) {
      throw new Error('Captured content looks like just a title. Reload the page (F5) and try again.');
    }
    if (!chat.messages.some((m) => m.role === 'user' || m.role === 'assistant')) {
      throw new Error("Couldn't tell your messages from the AI's on this page, so nothing was saved.");
    }
  }

  const settings = await getSettings();
  const namespace = `${settings.namespace_prefix}-${site}`;
  const saved = await saveNewMessages(chat, {
    namespace,
    tags: ['captured', site, 'extension'],
    source: `${site}-extension`,
    source_ref: chatRef(chat.url || tabUrl),
  });
  const result = {
    id: saved.id, parts: saved.parts, namespace,
    message_count: chat.messages.length,
    new_count: saved.new_count, unchanged: saved.new_count === 0,
  };
  if (result.unchanged) return result;

  // bookkeeping: count captures today for the popup
  const today = new Date().toISOString().slice(0, 10);
  const k = `count_${today}`;
  const cur = (await chrome.storage.local.get(k))[k] || 0;
  await chrome.storage.local.set({ [k]: cur + 1, last_capture: { site, at: Date.now() } });

  return result;
}

// ─── Backfill: import all claude.ai chats via internal API ────────────────
// One-shot. Persists progress in chrome.storage.local so the popup can render
// it across re-openings, and so we can resume cleanly across service-worker
// restarts. Idempotent: chats whose uuid we've already imported are skipped.
const BACKFILL_RATE_MS = 250;     // delay between API requests to be polite

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function findClaudeTab() {
  const tabs = await chrome.tabs.query({ url: ['https://claude.ai/*'] });
  if (tabs.length === 0) {
    throw new Error('Open a claude.ai tab first (any chat page is fine), then click Backfill again.');
  }
  // Prefer the active one in current window, else any.
  return tabs.find(t => t.active) ?? tabs[0];
}

async function setBackfillProgress(patch) {
  const cur = (await chrome.storage.local.get('backfill_progress')).backfill_progress || {};
  await chrome.storage.local.set({ backfill_progress: { ...cur, ...patch, ts: Date.now() } });
}

/**
 * Stop flag. The backfill loop reads this between iterations and exits
 * cleanly with status='paused' if true. Set by mnueron:backfill_stop.
 * Cleared at the start of every new backfill run.
 */
async function isStopRequested() {
  const r = await chrome.storage.local.get('backfill_stop_requested');
  return !!r.backfill_stop_requested;
}

async function setStopRequested(v) {
  await chrome.storage.local.set({ backfill_stop_requested: !!v });
}

async function startBackfill() {
  const settings = await getSettings();
  const tab = await findClaudeTab();

  // Fresh run = clear any stale stop signal from a previous pause.
  await setStopRequested(false);

  // Replace, not merge — clear any stale fields from a prior run.
  await chrome.storage.local.set({
    backfill_progress: {
      status: 'starting',
      done: 0, errors: 0, skipped: 0, total: 0, todo: 0,
      current: null, error: null,
      ts: Date.now(),
    },
  });

  let list;
  try {
    list = await chrome.tabs.sendMessage(tab.id, { type: 'mnueron:backfill_list' });
  } catch (e) {
    const hint =
      'Reload the claude.ai tab (F5), then click Backfill again. ' +
      'The page must be reloaded after the extension is updated so the content script re-injects.';
    await setBackfillProgress({ status: 'error', error: hint });
    throw new Error(hint);
  }
  if (!list?.ok) {
    await setBackfillProgress({ status: 'error', error: list?.error || 'failed to list chats' });
    throw new Error(list?.error || 'could not list chats');
  }

  const { orgId, conversations } = list;
  const stored = await chrome.storage.local.get('imported_chat_uuids');
  const imported = new Set(stored.imported_chat_uuids || []);

  const todo = conversations.filter(c => !imported.has(c.uuid));
  const skippedCount = conversations.length - todo.length;

  await setBackfillProgress({
    status: 'running',
    total: conversations.length,
    todo: todo.length,
    skipped: skippedCount,
    done: 0,
    errors: 0,
  });

  let done = 0, errors = 0;
  for (const conv of todo) {
    // Honor Stop button — exit cleanly. Already-imported uuids are
    // persisted below so Resume picks up where we left off automatically.
    if (await isStopRequested()) {
      await chrome.storage.local.set({ imported_chat_uuids: [...imported] });
      await setBackfillProgress({
        status: 'paused',
        done, errors,
        current: null,
      });
      await setStopRequested(false);
      return { done, errors, skipped: skippedCount, total: conversations.length, paused: true };
    }
    await setBackfillProgress({ current: conv.name || conv.uuid });
    try {
      const full = await chrome.tabs.sendMessage(tab.id, {
        type: 'mnueron:backfill_get',
        orgId, uuid: conv.uuid,
      });
      if (!full?.ok || !full.conversation) throw new Error(full?.error || 'fetch failed');

      const transcript = renderClaudeApiConv(full.conversation);
      if (!transcript || transcript.length < 20) {
        // Empty chat — record uuid so we don't keep retrying.
        imported.add(conv.uuid);
        continue;
      }
      const namespace = `${settings.namespace_prefix}-claude`;
      await saveTranscript(transcript, {
        namespace,
        tags: ['imported', 'claude', 'backfill'],
        source: 'claude-backfill',
        source_ref: `https://claude.ai/chat/${conv.uuid}`,
        metadata: {
          title: conv.name,
          created_at: conv.created_at,
          updated_at: conv.updated_at,
          message_count: (full.conversation.chat_messages || []).length,
          model: conv.model,
        },
      });
      imported.add(conv.uuid);
      done++;
    } catch (e) {
      errors++;
      console.warn('[mnueron] backfill chat failed', conv.uuid, e);
    }

    await setBackfillProgress({ done, errors });
    // Persist imported set every 10 to survive worker restarts
    if ((done + errors) % 10 === 0) {
      await chrome.storage.local.set({ imported_chat_uuids: [...imported] });
    }
    await sleep(BACKFILL_RATE_MS);
  }

  // Final flush
  await chrome.storage.local.set({ imported_chat_uuids: [...imported] });
  await setBackfillProgress({
    status: 'done',
    done, errors,
    current: null,
  });

  return { done, errors, skipped: skippedCount, total: conversations.length };
}

// ─── Message router ────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (!mayAsk(msg?.type, sender)) {
        sendResponse({ ok: false, error: 'not allowed from a web page' });
      } else if (msg.type === 'mnueron:capture') {
        // The button on the page: use the tab it's in. A service worker has no
        // "current window", so asking for the active tab can pick another one.
        const tab = sender.tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        if (!tab) throw new Error('No active tab.');
        const result = await captureFromTab(tab.id, tab.url);
        sendResponse({ ok: true, result });
      } else if (msg.type === 'mnueron:ping') {
        sendResponse({ ok: true, status: await ping() });
      } else if (msg.type === 'mnueron:get_settings') {
        sendResponse({ ok: true, settings: settingsFor(sender, await getSettings()) });
      } else if (msg.type === 'mnueron:open_options') {
        // Asked by the suggestions overlay onboarding card. Content scripts
        // can't open the options page directly under MV3 — they have to
        // bounce through the service worker.
        try { chrome.runtime.openOptionsPage(); } catch (e) {
          sendResponse({ ok: false, error: e?.message ?? String(e) });
          return;
        }
        sendResponse({ ok: true });
      } else if (msg.type === 'mnueron:recall_assist') {
        // The suggestions overlay (content script on claude.ai / chatgpt.com /
        // gemini.google.com) bounces its /api/recall/assist call through here
        // because MV3 content-script fetches use the page's origin and are
        // CORS-policed. Fetches from the service worker use the extension's
        // own origin (host_permissions-scoped), so they bypass CORS AND skip
        // the OPTIONS preflight that would otherwise hit the bare-domain to
        // www redirect.
        try {
          const result = await apiFetch('/api/recall/assist', {
            method: 'POST',
            body: JSON.stringify({
              text: msg.text || '',
              surface: msg.surface || 'chrome',
            }),
          });
          sendResponse({ ok: true, result });
        } catch (e) {
          sendResponse({ ok: false, error: e?.message ?? String(e) });
        }
      } else if (msg.type === 'mnueron:suggestion_outcome') {
        // Same bounce pattern for outcome-logging. Best-effort: we ack ok
        // even when the POST fails so the overlay's click flow keeps moving.
        try {
          await apiFetch('/api/recall/suggestion-outcome', {
            method: 'POST',
            body: JSON.stringify({
              outcome_id: msg.outcome_id,
              action: msg.action,
              acted_on_id: msg.acted_on_id,
            }),
          });
        } catch (e) {
          console.warn('[mnueron] suggestion_outcome failed:', e?.message ?? e);
        }
        sendResponse({ ok: true });
      } else if (msg.type === 'mnueron:set_settings') {
        await setSettings(msg.patch || {});
        sendResponse({ ok: true });
      } else if (msg.type === 'mnueron:backfill_start') {
        const result = await startBackfill();
        sendResponse({ ok: true, result });
      } else if (msg.type === 'mnueron:backfill_stop') {
        // Set the flag; the running loop reads it between iterations and
        // will flip status to 'paused' on its next check. We don't wait
        // for that here — the popup polls status separately.
        await setStopRequested(true);
        sendResponse({ ok: true });
      } else if (msg.type === 'mnueron:recall') {
        const result = await recallMemories({
          q: msg.q,
          namespace: msg.namespace,
          k: msg.k ?? 5,
        });
        sendResponse({ ok: true, result });
      } else if (msg.type === 'mnueron:recall_unified') {
        // New unified path — returns { memories, procedurals }. Callers
        // that opted in see runbooks alongside memories. Existing callers
        // using mnueron:recall keep getting the flat array they expect.
        const result = await recallUnified({
          q: msg.q,
          namespace: msg.namespace,
          k: msg.k ?? 5,
        });
        sendResponse({ ok: true, result });
      } else if (msg.type === 'mnueron:list_namespaces') {
        const result = await listNamespaces();
        sendResponse({ ok: true, result });
      } else if (msg.type === 'mnueron:inject_prompt') {
        // Forward from popup → active tab's content script.
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab) { sendResponse({ ok: false, error: 'no active tab' }); return; }
        try {
          const r = await chrome.tabs.sendMessage(tab.id, {
            type: 'mnueron:inject_prompt',
            text: msg.text || '',
          });
          sendResponse(r || { ok: false, error: 'no response from content script' });
        } catch (e) {
          sendResponse({ ok: false, error: 'page has no scraper loaded — reload the tab and try again' });
        }
      } else if (msg.type === 'mnueron:backfill_status') {
        const s = (await chrome.storage.local.get('backfill_progress')).backfill_progress || null;
        sendResponse({ ok: true, status: s });
      } else if (msg.type === 'mnueron:backfill_reset') {
        // Clears the imported-uuids cache so the next "Backfill" runs from
        // scratch. Useful when the scraper or extractor has been improved
        // and you want to re-pull older conversations through the new code.
        // Existing memories aren't deleted — but the server side is
        // idempotent on source_ref, so the re-import upserts rather than
        // duplicating.
        await chrome.storage.local.remove(['imported_chat_uuids', 'backfill_progress', 'backfill_stop_requested']);
        sendResponse({ ok: true });
      } else if (msg.type === 'mnueron:auto_capture_event') {
        // Content script tells us auto-capture should fire (e.g. user idle).
        const tab = sender.tab;
        if (!tab) return sendResponse({ ok: false, error: 'no tab' });
        const settings = await getSettings();
        if (!settings.auto_capture) return sendResponse({ ok: true, skipped: true });
        // Only real saved chats: not the home page, not a temporary chat.
        if (!/\/[0-9a-z:_-]{20,}/i.test(new URL(tab.url).pathname) || /temporary-chat=true/.test(tab.url)) {
          return sendResponse({ ok: true, skipped: true });
        }
        const result = await captureFromTab(tab.id, tab.url);
        sendResponse({ ok: true, result });
      } else {
        sendResponse({ ok: false, error: 'unknown message type' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true;   // keep the channel open for async sendResponse
});

// Keyboard shortcut. The result shows as a badge on the toolbar button.
chrome.commands?.onCommand.addListener(async (command, tab) => {
  if (command !== 'capture-chat' || !tab) return;
  let text = '✓';
  try { await captureFromTab(tab.id, tab.url); } catch (e) { text = '!'; console.warn('[mnueron] shortcut save failed:', e?.message ?? e); }
  await chrome.action.setBadgeText({ tabId: tab.id, text });
  await wait(4000);
  await chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {});
});

// First install: open options page so the user can set the backend URL.
chrome.runtime.onInstalled.addListener(details => {
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
});
