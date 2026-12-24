/**
 * Mnueron Studio inside VS Code (phase 1).
 *
 *   - "Studio" sidebar panel: chat that uses your Mnueron memory as context,
 *     through the same /api/studio/chat as the web app (same billing,
 *     allowance, own-key setting and provider rules).
 *   - Optional: send the current selection with the question.
 *   - Code blocks in answers have Insert (at the cursor) and Copy.
 *   - Status bar model picker (Auto or a specific model).
 *   - "mnueron: Studio usage" shows this period's spend.
 *
 * Needs hosted mode and "mnueron: Sign in". The token never reaches the
 * webview: all requests are made here, in the extension.
 */
import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';

import { getToken, onDidChangeToken } from './auth.js';
import { lineStats, parseChanges, type FileChange } from './runtime/changes.js';
import { gatherWorkspaceContext } from './runtime/context.js';
import { investigate, type AgentReply } from './runtime/agent.js';
import { WorkspaceTools } from './runtime/agent-tools.js';
import { esc, markdown } from './runtime/markdown.js';
import { panelHtml } from './runtime/panel-html.js';
import { isSvgBlock, svgDataUrl } from './runtime/visuals.js';
import { CODE_GLOB, EXCLUDE_GLOB, RepoIndex } from './runtime/repo-index.js';
import { DETECT_FILES, detectTestCommand, failureSummary, runTests } from './runtime/tests.js';

/** Studio modes (mirrors /api/studio/modes; the server holds the instructions). */
export const MODES = [
  { id: 'chat', label: 'Chat', wantsCode: false },
  { id: 'ask', label: 'Ask', wantsCode: true },
  { id: 'plan', label: 'Plan', wantsCode: true },
  { id: 'build', label: 'Build', wantsCode: true },
  { id: 'debug', label: 'Debug', wantsCode: true },
  { id: 'refactor', label: 'Refactor', wantsCode: true },
  { id: 'review', label: 'Review', wantsCode: true },
  { id: 'test', label: 'Test', wantsCode: true },
  // Looks through the project by itself with read-only tools (/api/studio/agent).
  { id: 'investigate', label: 'Investigate', wantsCode: false },
  // Fixes, changes or translates code across files. Nothing is written until each diff is approved.
  { id: 'cowork', label: 'Co-work', wantsCode: false },
  // Makes a picture with the workspace's own OpenAI key (/api/studio/images), not a chat answer.
  { id: 'image', label: 'Image', wantsCode: false },
] as const;
export type ModeId = (typeof MODES)[number]['id'];
const MODE_KEY = 'mnueron.studio.mode';
const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const;
const IMAGE_QUALITIES = ['low', 'medium', 'high'] as const;

/** A screenshot or image from the panel (already resized there), base64 without the data: prefix. */
export interface PanelImage { mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string }
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/** Images from the webview, checked before they leave the extension. Pure. */
export function cleanImages(raw: unknown): PanelImage[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((i): i is PanelImage => !!i && typeof i === 'object' && IMAGE_MIMES.includes((i as PanelImage).mime) && typeof (i as PanelImage).data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test((i as PanelImage).data)).slice(0, 4);
}

type Msg = { role: 'user' | 'assistant'; content: string };
const MODEL_KEY = 'mnueron.studio.model';
const MAX_HISTORY = 20;
const MAX_SELECTION_CHARS = 12_000;
const out = vscode.window.createOutputChannel('Mnueron Studio');
const log = (m: string) => out.appendLine(`${new Date().toISOString()}  ${m}`);

function cfg() {
  const c = vscode.workspace.getConfiguration('mnueron');
  const ns = (c.get<string>('activeNamespace', 'default') ?? '').trim();
  return {
    mode: c.get<'local' | 'hosted'>('mode', 'local'),
    hostedUrl: c.get<string>('hostedUrl', 'https://www.mnueron.com').replace(/\/$/, ''),
    /** Most one co-work task may cost, in dollars. */
    taskBudgetUsd: Math.min(5, Math.max(0.05, Number(c.get<number>('studio.taskBudgetUsd', 0.5)) || 0.5)),
    /** Studio's project = the extension's active namespace; "default" means all projects. */
    project: ns && ns !== 'default' ? ns : null,
  };
}

async function api<T>(path: string, init: RequestInit = {}): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string; why?: string[]; detail?: string }> {
  const token = getToken();
  if (!token) return { ok: false, status: 401, error: "Run 'mnueron: Sign in' first." };
  const { hostedUrl } = cfg();
  let r: Response;
  try {
    r = await fetch(`${hostedUrl}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return { ok: false, status: 499, error: 'Stopped.' };
    return { ok: false, status: 0, error: `Couldn't reach ${hostedUrl}: ${(e as Error).message}` };
  }
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) {
    const extra = [j.reason && `reason=${j.reason}`, j.mode && `mode=${j.mode}`, j.request_id && `request=${j.request_id}`, r.headers.get('x-vercel-id') && `vercel=${r.headers.get('x-vercel-id')}`].filter(Boolean).join(' ');
    return { ok: false, status: r.status, error: typeof j.error === 'string' ? j.error : `HTTP ${r.status}`, why: Array.isArray(j.why) ? (j.why as string[]) : undefined, detail: extra || undefined };
  }
  return { ok: true, data: j as T };
}

/**
 * POST with stream:true and read Server-Sent Events: status and text as they
 * arrive, then the final JSON (same shape as a non-streaming reply). Falls
 * back to a plain JSON reply if the server doesn't stream. Exported for tests.
 */
export async function apiStream<T>(path: string, body: Record<string, unknown>, onEvent: (event: string, data: Record<string, unknown>) => void, signal?: AbortSignal): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string; why?: string[]; detail?: string }> {
  const token = getToken();
  if (!token) return { ok: false, status: 401, error: "Run 'mnueron: Sign in' first." };
  const { hostedUrl } = cfg();
  let r: Response;
  try {
    r = await fetch(`${hostedUrl}${path}`, { method: 'POST', signal, headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, stream: true }) });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return { ok: false, status: 499, error: 'Stopped.' };
    return { ok: false, status: 0, error: `Couldn't reach ${hostedUrl}: ${(e as Error).message}` };
  }
  const fail = (j: Record<string, unknown>, status: number) => ({ ok: false as const, status, error: typeof j.error === 'string' ? j.error : `HTTP ${status}`, why: Array.isArray(j.why) ? (j.why as string[]) : undefined, detail: [j.reason && `reason=${j.reason}`, j.mode && `mode=${j.mode}`, j.request_id && `request=${j.request_id}`].filter(Boolean).join(' ') || undefined });
  if (!(r.headers.get('content-type') ?? '').includes('text/event-stream') || !r.body) {
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return r.ok ? { ok: true, data: j as T } : fail(j, r.status);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let final: { ok: true; data: T } | ReturnType<typeof fail> | null = null;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let k: number;
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, k); buf = buf.slice(k + 2);
        const event = /^event: (.+)$/m.exec(raw)?.[1]?.trim() ?? 'message';
        const dataLine = raw.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        let data: Record<string, unknown> = {};
        try { data = JSON.parse(dataLine || '{}'); } catch { continue; }
        if (event === 'done') final = { ok: true, data: data as T };
        else if (event === 'error') final = fail(data, typeof data.status === 'number' ? data.status : 500);
        else if (event !== 'ping') onEvent(event, data);
      }
    }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return { ok: false, status: 499, error: 'Stopped.' };
    return { ok: false, status: 0, error: `The answer was cut off: ${(e as Error).message}` };
  }
  return final ?? { ok: false, status: 0, error: 'The answer was cut off before it finished.' };
}

/** An answer → safe HTML: formatted text, and code blocks that can be applied, inserted or copied. Pure. */
export function renderAnswer(text: string): string {
  // Groups per block: language, optional file= path, code.
  const parts = text.split(/```([\w+#.-]*)(?:[ \t]+file=("[^"\n]+"|'[^'\n]+'|\S+))?[^\n]*\n([\s\S]*?)```/g);
  let html = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 4 === 0) html += markdown(parts[i]);
    else if (i % 4 === 3) {
      // A block inside a list item is indented with it: drop that indent so copied code is right.
      const indent = /(?:^|\n)([ \t]+)$/.exec(parts[i - 3])?.[1] ?? '';
      const code = indent ? parts[i].split('\n').map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l.trimStart())).join('\n') : parts[i];
      const file = (parts[i - 1] || '').replace(/^["']|["']$/g, '');
      const lang = esc(file ? `${parts[i - 2] || ''} · ${file}` : parts[i - 2] || '');
      // SVG: show the picture; the source is one click away.
      const img = isSvgBlock(parts[i - 2] || '', code, file) ? svgDataUrl(code) : null;
      html += img
        ? `<div class="code art"><div class="bar"><span>${lang || 'svg'} · image</span><button data-act="toggle">Code</button><button data-act="copy">Copy</button></div><img class="pv" alt="SVG image" src="${img}"><pre style="display:none"><code>${esc(code)}</code></pre></div>`
        : `<div class="code"><div class="bar"><span>${lang}</span><button data-act="apply" title="Preview as a diff, then apply">Apply</button><button data-act="insert">Insert</button><button data-act="copy">Copy</button></div><pre><code>${esc(code)}</code></pre></div>`;
    }
  }
  return html;
}

export class StudioViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'mnueron.studio';
  private view?: vscode.WebviewView;
  private panel?: vscode.WebviewPanel;
  private lastEditor?: vscode.TextEditor;
  /** Where the code sent with the last question came from: "Apply" targets it. */
  private target?: { uri: vscode.Uri; range: vscode.Range; file: string };
  private history: Msg[] = [];
  /** The saved chat this panel is continuing (migration 100); null = a new chat. */
  private conversationId: string | null = null;
  /** File changes from the last answer, waiting for review. */
  private pending: FileChange[] = [];
  /** The files the last review changed, so it can be undone in one go. */
  private checkpoint: { path: string; uri: vscode.Uri; before: string; exists: boolean; after: string }[] = [];
  private busy = false;
  /** Pictures made in this panel, kept so Save can write them (they aren't stored on the server). */
  private readonly made = new Map<string, { data: string; prompt: string }>();
  /** Cancels the answer being written (the Stop button). */
  private abort?: AbortController;

  /** Repository index (local runtime), built on first use in a trusted workspace. */
  readonly index = new RepoIndex();

  constructor(private readonly context: vscode.ExtensionContext) {
    context.subscriptions.push(this.index);
    this.lastEditor = vscode.window.activeTextEditor;
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor((e) => { if (e) this.lastEditor = e; }));
  }

  /** The text editor the developer is working in (webviews take focus away from it). */
  editor(): vscode.TextEditor | undefined {
    return vscode.window.activeTextEditor ?? this.lastEditor;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.attach(view.webview);
    this.context.subscriptions.push(onDidChangeToken(() => this.post(this.state())));
    this.post(this.state());
  }

  /** Developer mode: Studio as a full editor tab beside the code. */
  openPanel(): void {
    if (this.panel) { this.panel.reveal(vscode.ViewColumn.Beside, true); return; }
    this.panel = vscode.window.createWebviewPanel('mnueron.studioPanel', 'Mnueron Studio', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true });
    // The full-colour Mnueron logo on the Studio tab.
    this.panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.png');
    this.attach(this.panel.webview);
    this.panel.onDidDispose(() => { this.panel = undefined; }, undefined, this.context.subscriptions);
    const wv = this.panel.webview;
    void wv.postMessage(this.state());
    for (const h of this.history) void wv.postMessage(h.role === 'user' ? { type: 'user', text: h.content.split('\n\nSelected code from')[0], withSelection: h.content.includes('\n\nSelected code from') } : { type: 'assistant', html: renderAnswer(h.content), text: h.content, meta: '' });
  }

  private attach(webview: vscode.Webview): void {
    webview.options = { enableScripts: true };
    webview.html = this.html();
    webview.onDidReceiveMessage(async (m) => {
      if (m.type === 'send') log('message received from panel');
      if (m.type === 'ready') { void webview.postMessage(this.state()); return; }
      if (m.type === 'send' && typeof m.text === 'string') await this.send(m.text, m.withSelection === true, { useCode: m.useCode !== false, images: cleanImages(m.images), size: m.size, quality: m.quality });
      else if (m.type === 'mode' && typeof m.mode === 'string' && MODES.some((x) => x.id === m.mode)) { await this.context.globalState.update(MODE_KEY, m.mode); this.refreshStatus(); }
      else if (m.type === 'reviewChanges') await this.reviewChanges();
      else if (m.type === 'undoChanges') await this.undoChanges();
      else if (m.type === 'saveImage' && typeof m.id === 'string') await this.saveImage(m.id);
      else if (m.type === 'stop') this.abort?.abort();
      else if (m.type === 'runTests') void vscode.commands.executeCommand('mnueron.studio.runTests');
      else if (m.type === 'insert' && typeof m.code === 'string') await insertAtCursor(m.code, this.editor());
      else if (m.type === 'apply' && typeof m.code === 'string') await this.apply(m.code);
      else if (m.type === 'copy' && typeof m.code === 'string') await vscode.env.clipboard.writeText(m.code);
      else if (m.type === 'new') this.reset();
      else if (m.type === 'signin') void vscode.commands.executeCommand('mnueron.signIn');
      else if (m.type === 'history') void vscode.commands.executeCommand('mnueron.studio.openChat');
      else if (m.type === 'project') void vscode.commands.executeCommand('mnueron.switchNamespace');
      else if (m.type === 'usage') void vscode.commands.executeCommand('mnueron.studio.usage');
      else if (m.type === 'model') void vscode.commands.executeCommand('mnueron.studio.pickModel');
    }, undefined, this.context.subscriptions);
  }

  /** Load a saved chat into the panel and continue it. */
  async loadConversation(id: string): Promise<void> {
    const r = await api<{ conversation: { id: string; title: string }; messages: { role: 'user' | 'assistant'; content: string; model?: string; costMicros?: number; billing?: string; notes?: unknown[] }[] }>(`/api/studio/conversations/${encodeURIComponent(id)}`);
    if (!r.ok) { void vscode.window.showErrorMessage(`mnueron: ${r.error}`); return; }
    this.history = r.data.messages.map((m) => ({ role: m.role, content: m.content })).slice(-MAX_HISTORY);
    this.conversationId = r.data.conversation.id;
    this.target = undefined;
    this.openPanel();
    this.post({ type: 'clear' });
    this.post(this.state());
    for (const m of r.data.messages) {
      if (m.role === 'user') this.post({ type: 'user', text: m.content.split('\n\nSelected code from')[0], withSelection: m.content.includes('\n\nSelected code from') });
      else {
        const cost = typeof m.costMicros === 'number' ? ` · $${(m.costMicros / 1e6).toFixed(4)}` : '';
        this.post({ type: 'assistant', html: renderAnswer(m.content), text: m.content, meta: `${m.model ?? ''}${cost}${m.billing === 'byok' ? ' on your OpenAI account' : ''}`, notes: Array.isArray(m.notes) ? m.notes.slice(0, 20) : [] });
      }
    }
    log(`opened saved chat ${r.data.conversation.id}`);
  }

  /** Review the last answer's file changes one by one: diff, then Apply / Skip / Stop. Nothing changes without a yes. */
  async reviewChanges(): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root || this.pending.length === 0) { void vscode.window.showInformationMessage('mnueron: no file changes to review.'); return; }
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('mnueron: trust this workspace before applying changes.'); return; }
    const items = [];
    for (const c of this.pending) {
      const uri = vscode.Uri.joinPath(root, ...c.path.split('/'));
      let before = '';
      let exists = true;
      try { before = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)); } catch { exists = false; }
      const st = lineStats(before, c.content);
      items.push({ label: c.path, description: exists ? `+${st.added} −${st.removed}` : `new file, ${c.content.split('\n').length} lines`, picked: true, change: c, uri, before, exists });
    }
    const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Choose the files to review (each opens as a diff before anything changes)' });
    if (!chosen || chosen.length === 0) return;
    let applied = 0;
    let all = false;
    const done: typeof this.checkpoint = [];
    for (const it of chosen) {
      // Co-work knows what the file looked like when it made the change: never build on a different version.
      if (it.change.base !== undefined && (it.change.base === null ? it.exists : !it.exists || it.before !== it.change.base)) {
        void vscode.window.showWarningMessage(`mnueron: ${it.change.path} changed since Studio read it, so it was skipped. Ask again to redo it.`);
        continue;
      }
      const key = `${Date.now()}-${applied}-${it.label}`;
      proposals.set(key, it.change.content);
      const right = vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: '/' + it.change.path, query: key });
      const left = it.exists ? it.uri : vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: '/' + it.change.path, query: key + '-empty' });
      if (!it.exists) proposals.set(key + '-empty', '');
      if (!all) await vscode.commands.executeCommand('vscode.diff', left, right, `${it.change.path} ↔ Studio's change${it.exists ? '' : ' (new file)'}`, { preview: true, viewColumn: vscode.ViewColumn.One });
      let pick: string | undefined = all ? 'Apply' : await vscode.window.showInformationMessage(`Apply Studio's change to ${it.change.path}?`, 'Apply', 'Skip', ...(chosen.length > 1 ? ['Apply all'] : []), 'Stop');
      if (pick === 'Apply all') { all = true; pick = 'Apply'; }
      proposals.delete(key); proposals.delete(key + '-empty');
      if (pick === 'Stop' || pick === undefined) break;
      if (pick !== 'Apply') continue;
      // Refuse if the file changed since the review started: never overwrite the developer's edits.
      let now = '';
      let existsNow = true;
      try { now = new TextDecoder().decode(await vscode.workspace.fs.readFile(it.uri)); } catch { existsNow = false; }
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === it.uri.toString());
      if (existsNow !== it.exists || now !== it.before || (open && open.isDirty && open.getText() !== it.before)) {
        void vscode.window.showWarningMessage(`mnueron: ${it.change.path} changed while you were reviewing, so it was skipped.`);
        continue;
      }
      const edit = new vscode.WorkspaceEdit();
      if (it.exists) {
        const doc = await vscode.workspace.openTextDocument(it.uri);
        edit.replace(it.uri, new vscode.Range(0, 0, doc.lineCount, 0), it.change.content);
      } else {
        edit.createFile(it.uri, { ignoreIfExists: false });
        edit.insert(it.uri, new vscode.Position(0, 0), it.change.content);
      }
      if (await vscode.workspace.applyEdit(edit)) { applied++; done.push({ path: it.change.path, uri: it.uri, before: it.before, exists: it.exists, after: it.change.content }); log(`applied Studio change to ${it.change.path}`); }
    }
    // Applied edits are left unsaved, so Ctrl+Z and the Source Control view can undo them.
    if (applied) {
      this.checkpoint = done;
      this.pending = this.pending.filter((c) => !done.some((d) => d.path === c.path));
      this.post({ type: 'applied', files: done.map((d) => d.path), left: this.pending.length });
    }
    if (applied) void vscode.window.showInformationMessage(`mnueron: applied ${applied} file change(s). They're unsaved: review, then save.`);
  }

  /** Undo the last review: put each file back, unless it was edited since. */
  async undoChanges(): Promise<void> {
    if (!this.checkpoint.length) { void vscode.window.showInformationMessage('mnueron: there are no Studio changes to undo.'); return; }
    const same = (a: string, b: string) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
    const kept: typeof this.checkpoint = [];
    let undone = 0;
    for (const it of [...this.checkpoint].reverse()) {
      let ok = false;
      try {
        const doc = await vscode.workspace.openTextDocument(it.uri);
        if (same(doc.getText(), it.after)) {
          const edit = new vscode.WorkspaceEdit();
          if (it.exists) edit.replace(it.uri, new vscode.Range(0, 0, doc.lineCount, 0), it.before);
          else edit.deleteFile(it.uri, { ignoreIfNotExists: true });
          ok = await vscode.workspace.applyEdit(edit);
        }
      } catch { /* gone or unreadable: leave it alone */ }
      if (ok) undone++; else kept.push(it);
    }
    this.checkpoint = kept.reverse();
    log(`undid ${undone} Studio change(s)${kept.length ? `; left ${kept.map((k) => k.path).join(', ')}` : ''}`);
    this.post({ type: 'undone', count: undone, kept: kept.map((k) => k.path) });
    if (kept.length) void vscode.window.showWarningMessage(`mnueron: left as they are because they changed since: ${kept.map((k) => k.path).join(', ')}.`);
  }

  /** Show Studio's code as a diff against the target (or cursor), then apply only on the user's yes. */
  async apply(code: string): Promise<void> {
    const t = this.target;
    let uri: vscode.Uri, range: vscode.Range, file: string;
    if (t) ({ uri, range, file } = t);
    else {
      const ed = this.editor();
      if (!ed) { void vscode.window.showWarningMessage('mnueron: open the file to change first, or use Copy.'); return; }
      uri = ed.document.uri; range = ed.selection; file = vscode.workspace.asRelativePath(uri);
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const before = doc.getText();
    const proposed = before.slice(0, doc.offsetAt(range.start)) + code + before.slice(doc.offsetAt(range.end));
    const key = `${Date.now()}`;
    proposals.set(key, proposed);
    const right = vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: '/' + file, query: key });
    await vscode.commands.executeCommand('vscode.diff', uri, right, `${file} ↔ Studio's change`, { preview: true, viewColumn: vscode.ViewColumn.One });
    const pick = await vscode.window.showInformationMessage(`Apply Studio's change to ${file}?`, { modal: false }, 'Apply', 'Discard');
    proposals.delete(key);
    if (pick !== 'Apply') return;
    if (doc.getText() !== before) { void vscode.window.showWarningMessage(`mnueron: ${file} changed while you were reviewing. Ask again or use Copy.`); return; }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, range, code);
    if (await vscode.workspace.applyEdit(edit)) {
      log(`applied Studio change to ${file}`);
      this.target = undefined;
      await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One });
    }
  }

  /** Open Studio in a mode, ready to type. */
  async startMode(mode: ModeId): Promise<void> {
    await this.context.globalState.update(MODE_KEY, mode);
    this.openPanel();
    this.post({ type: 'mode', mode });
    this.refreshStatus();
  }

  refreshStatus(): void {
    this.post(this.state());
  }

  reset(): void {
    this.history = [];
    this.made.clear();
    this.conversationId = null;
    this.post({ type: 'clear' });
  }

  /** What the panel's header and options show. */
  private state(): Record<string, unknown> {
    const hosted = cfg().mode === 'hosted';
    const signIn = hosted && !getToken();
    return {
      type: 'state', mode: this.mode(), project: cfg().project ?? 'All projects', model: this.context.globalState.get<string>(MODEL_KEY) || 'Auto · Best model', signIn,
      notice: !hosted ? "Studio needs hosted mode: set 'mnueron.mode' to hosted in Settings." : signIn ? 'Sign in to use Studio.' : '',
    };
  }

  private post(m: unknown): void {
    void this.view?.webview.postMessage(m);
    void this.panel?.webview.postMessage(m);
  }

  mode(): ModeId {
    const m = this.context.globalState.get<string>(MODE_KEY);
    return (MODES.find((x) => x.id === m)?.id ?? 'chat') as ModeId;
  }

  /** Investigate (read-only) or Co-work (also proposes edits, held in memory until they're approved). */
  async runTask(kind: 'investigate' | 'cowork', question: string, useCode = true): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const stop = !folder || folder.uri.scheme !== 'file' ? 'Open a project folder first, so there is code to look through.'
      : !vscode.workspace.isTrusted ? 'Trust this workspace first. Studio only reads code in folders you trust.'
      : !useCode ? 'Turn on “Use workspace code” in Options, so Studio may read this project.'
      : kind === 'cowork' && (vscode.workspace.textDocuments ?? []).some((d) => d.isDirty && d.uri.scheme === 'file') ? 'Save your open files first, so Studio works from your latest code.' : null;
    if (stop) { this.post({ type: 'error', text: stop }); return; }
    this.busy = true;
    this.post({ type: 'user', text: question, mode: kind });
    this.post({ type: 'busy', on: true });
    this.post({ type: 'progress', text: 'Looking through your code…' });
    this.abort = new AbortController();
    const signal = this.abort.signal;
    let files: Promise<string[]> | undefined;
    const tools = new WorkspaceTools(folder!.uri.fsPath, () => (files ??= Promise.resolve(vscode.workspace.findFiles(new vscode.RelativePattern(folder!, CODE_GLOB), EXCLUDE_GLOB, 5000)).then((u) => u.map((x) => vscode.workspace.asRelativePath(x, false)))), kind === 'cowork');
    const offer = () => {
      this.pending = tools.changes();
      if (this.pending.length) this.post({ type: 'changes', files: this.pending.map((c) => c.path), rejected: [] });
    };
    const steps: string[] = [];
    const usd = (m: number) => `$${(m / 1e6).toFixed(m < 10_000 ? 4 : 2)}`;
    log(`${kind} in ${folder!.name}, limit $${cfg().taskBudgetUsd}`);
    try {
      const r = await investigate({
        kind, question, tools, signal, budgetMicros: Math.round(cfg().taskBudgetUsd * 1e6),
        history: this.history.slice(-10),
        model: this.context.globalState.get<string>(MODEL_KEY) || undefined,
        step: (body) => api<AgentReply>('/api/studio/agent', { method: 'POST', signal, body: JSON.stringify({ ...body, client: 'vscode', repository: folder!.name, ...(this.conversationId ? { conversation_id: this.conversationId } : {}), ...(cfg().project ? { namespace: cfg().project } : {}) }) }),
        onActivity: (label, cost) => { steps.push(label); log(`  ${label}`); this.post({ type: 'activity', text: label }); this.post({ type: 'progress', text: `Working… ${usd(cost)} so far` }); },
      });
      if (!r.ok) {
        log(`${kind} failed: HTTP ${r.status} ${r.error} after ${usd(r.costMicros)}`);
        this.post({ type: 'error', text: `${r.error}${r.costMicros ? ` This task cost ${usd(r.costMicros)}.` : ''}`, signIn: r.status === 401 });
        if (tools.changes().length) { this.post({ type: 'error', text: 'It stopped before finishing. The changes proposed so far may be incomplete: check them carefully.' }); offer(); }
        return;
      }
      if (r.reply.conversation_id) this.conversationId = r.reply.conversation_id;
      this.history.push({ role: 'user', content: question }, { role: 'assistant', content: r.reply.text });
      this.history = this.history.slice(-MAX_HISTORY);
      const bits = [`${r.reply.model.provider}/${r.reply.model.modelId}`, `${usd(r.costMicros)}${r.reply.billing === 'byok' ? ' on your OpenAI account' : ''}`, `${tools.filesRead.size} files read`];
      if (tools.masked) bits.push(`${tools.masked} secret values masked`);
      if (r.limited) bits.push('stopped at the task limit');
      else if (r.reply.finishReason === 'length') bits.push('stopped at the length limit');
      this.post({ type: 'assistant', html: renderAnswer(r.reply.text), text: r.reply.text, meta: bits.join(' · '), steps, notes: r.notes.slice(0, 20) });
      if (kind === 'cowork') offer();
      log(`${kind} done: ${r.steps} steps, ${usd(r.costMicros)}, read ${[...tools.filesRead].join(', ') || 'nothing'}`);
    } catch (e) {
      log(`${kind} error: ${(e as Error).message}`);
      this.post({ type: 'error', text: `Studio failed: ${(e as Error).message}` });
    } finally {
      this.abort = undefined;
      this.busy = false;
      this.post({ type: 'busy', on: false });
    }
  }

  /** Image mode: one picture from a description. Only the description is sent, never code or a selection. */
  async makeImage(prompt: string, opts: { size?: unknown; quality?: unknown } = {}): Promise<void> {
    const size = IMAGE_SIZES.find((s) => s === opts.size) ?? '1024x1024';
    const quality = IMAGE_QUALITIES.find((q) => q === opts.quality) ?? 'medium';
    this.busy = true;
    this.post({ type: 'user', text: prompt, mode: 'image' });
    this.post({ type: 'busy', on: true });
    this.post({ type: 'progress', text: 'Making your image. This can take up to two minutes…' });
    log(`image (${size}, ${quality}) to ${cfg().hostedUrl}/api/studio/images`);
    this.abort = new AbortController();
    try {
      const r = await api<{ image: { mime: string; data: string }; text: string; model: { provider: string; modelId: string }; costMicros: number | null; conversation_id?: string | null }>('/api/studio/images', {
        method: 'POST',
        signal: this.abort.signal,
        body: JSON.stringify({ request_id: randomUUID(), prompt, size, quality, client: 'vscode', ...(this.conversationId ? { conversation_id: this.conversationId } : {}), ...(cfg().project ? { namespace: cfg().project } : {}) }),
      });
      if (!r.ok) {
        log(`image failed: HTTP ${r.status} ${r.error}${r.detail ? ' | ' + r.detail : ''}`);
        this.post({ type: 'error', text: r.status === 499 ? 'Stopped. OpenAI may still bill an image it had started.' : r.error, signIn: r.status === 401 });
        return;
      }
      if (r.data.image?.mime !== 'image/jpeg' || cleanImages([r.data.image]).length !== 1) { this.post({ type: 'error', text: "The server's reply didn't contain a usable image." }); return; }
      if (r.data.conversation_id) this.conversationId = r.data.conversation_id;
      this.history.push({ role: 'user', content: prompt }, { role: 'assistant', content: r.data.text });
      this.history = this.history.slice(-MAX_HISTORY);
      const id = randomUUID();
      this.made.set(id, { data: r.data.image.data, prompt });
      const cost = typeof r.data.costMicros === 'number' ? `$${(r.data.costMicros / 1e6).toFixed(r.data.costMicros < 10_000 ? 4 : 2)}` : 'cost not reported';
      this.post({ type: 'image', id, src: `data:image/jpeg;base64,${r.data.image.data}`, alt: prompt, meta: `${r.data.model.provider}/${r.data.model.modelId} · ${cost} on your OpenAI account · ${size}, ${quality}` });
    } catch (e) {
      log(`image error: ${(e as Error).message}`);
      this.post({ type: 'error', text: `Studio failed: ${(e as Error).message}` });
    } finally {
      this.abort = undefined;
      this.busy = false;
      this.post({ type: 'busy', on: false });
    }
  }

  /** Save a made picture where the developer chooses. */
  async saveImage(id: string): Promise<void> {
    const img = this.made.get(id);
    if (!img) { void vscode.window.showWarningMessage('mnueron: that image is no longer available. Generate it again.'); return; }
    const name = `${img.prompt.replace(/[^\w -]+/g, '').trim().slice(0, 40).trim().replace(/\s+/g, '-') || 'image'}.jpg`;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = await vscode.window.showSaveDialog({ ...(root ? { defaultUri: vscode.Uri.joinPath(root, name) } : {}), filters: { 'JPEG image': ['jpg', 'jpeg'] } });
    if (!uri) return;
    try {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(img.data, 'base64'));
      void vscode.window.showInformationMessage('mnueron: image saved.');
    } catch (e) {
      void vscode.window.showErrorMessage(`mnueron: couldn't save the image: ${(e as Error).message}`);
    }
  }

  async send(text: string, withSelection: boolean, opts: { useCode?: boolean; mode?: ModeId; images?: PanelImage[]; size?: unknown; quality?: unknown } = {}): Promise<void> {
    if (this.busy || !text.trim()) return;
    if (cfg().mode !== 'hosted') { const m = "Studio needs hosted mode. Set 'mnueron.mode' to hosted in Settings."; this.post({ type: 'error', text: m }); void vscode.window.showWarningMessage(`Mnueron: ${m}`); return; }
    if ((opts.mode ?? this.mode()) === 'image') {
      if (opts.images?.length) { this.post({ type: 'error', text: 'Image mode works from text only for now. Remove the attached images.' }); return; }
      await this.makeImage(text.trim(), opts);
      return;
    }
    const taskKind = opts.mode ?? this.mode();
    if (taskKind === 'investigate' || taskKind === 'cowork') {
      if (opts.images?.length) { this.post({ type: 'error', text: "This mode can't use images yet. Remove them, or use Debug." }); return; }
      await this.runTask(taskKind, text.trim(), opts.useCode !== false);
      return;
    }
    let content = text.trim();
    let task: 'chat' | 'code' = 'chat';
    const ed = this.editor();
    const mode = opts.mode ?? this.mode();
    // In code modes the workspace code already carries the selection; don't send it twice.
    const codeContext = !!MODES.find((x) => x.id === mode)?.wantsCode && opts.useCode !== false && vscode.workspace.isTrusted;
    if (withSelection && ed && !ed.selection.isEmpty) {
      this.target = { uri: ed.document.uri, range: ed.selection, file: vscode.workspace.asRelativePath(ed.document.uri) };
      task = 'code';
    }
    if (withSelection && ed && !ed.selection.isEmpty && !codeContext) {
      const sel = ed.document.getText(ed.selection).slice(0, MAX_SELECTION_CHARS);
      const file = vscode.workspace.asRelativePath(ed.document.uri);
      content += `\n\nSelected code from ${file} (${ed.document.languageId}):\n\`\`\`${ed.document.languageId}\n${sel}\n\`\`\``;
      task = 'code';
    }
    // Code modes bring in workspace code (local runtime: trusted workspaces, secrets filtered).
    let codeFiles: string[] = [];
    if (MODES.find((x) => x.id === mode)?.wantsCode && opts.useCode !== false) {
      try {
        const wc = await gatherWorkspaceContext(text, ed, vscode.workspace.isTrusted ? this.index : undefined);
        if (wc) {
          content += `\n\n${wc.block}`;
          codeFiles = wc.files;
          log(`workspace code: ${wc.files.join(', ')}${wc.redactions ? ` (${wc.redactions} secret values masked)` : ''}`);
        } else if (!vscode.workspace.isTrusted) {
          log('workspace code skipped: this workspace is not trusted');
        }
      } catch (e) {
        log(`workspace code failed: ${(e as Error).message}`);
      }
    }
    this.history.push({ role: 'user', content });
    this.history = this.history.slice(-MAX_HISTORY);
    this.busy = true;
    this.post({ type: 'user', text: text.trim(), withSelection: task === 'code', files: codeFiles, mode, images: opts.images?.length ?? 0 });
    this.post({ type: 'busy', on: true });
    log(`sending (${task}) to ${cfg().hostedUrl}/api/studio/chat`);
    let done!: () => void;
    void vscode.window.withProgress({ location: { viewId: StudioViewProvider.viewType }, title: 'Studio is thinking…' }, () => new Promise<void>((res) => { done = res; }));
    try {
      const model = this.context.globalState.get<string>(MODEL_KEY) || undefined;
      const repo = vscode.workspace.workspaceFolders?.[0]?.name;
      this.abort = new AbortController();
      let soFar = '';
      let liveTimer: ReturnType<typeof setTimeout> | undefined;
      const r = await apiStream<{ text: string; model: { provider: string; modelId: string }; costMicros: number; billing: string; context: { used: number }; notes?: { n: number; kind: string; source: string; date?: string; preview: string }[]; conversation_id?: string | null; mode?: { id: string; proposesChanges: boolean } | null }>('/api/studio/chat',
        { request_id: randomUUID(), messages: this.history.map((h, i) => (i === this.history.length - 1 && opts.images?.length ? { ...h, images: opts.images } : h)), task, model, repository: repo, client: 'vscode', mode, ...(this.conversationId ? { conversation_id: this.conversationId } : {}), ...(cfg().project ? { namespace: cfg().project } : {}) },
        (event, data) => {
          if (event === 'status' && data.stage === 'context') this.post({ type: 'progress', text: `Searched memory: ${data.notes} note${data.notes === 1 ? '' : 's'}…` });
          else if (event === 'status' && data.stage === 'model') this.post({ type: 'progress', text: `Writing with ${data.model ?? 'the model'}…` });
          else if (event === 'delta' && typeof data.text === 'string') {
            soFar += data.text;
            this.post({ type: 'live', text: data.text });
            // Formatted while it's written, a few times a second. An open code block is closed for the preview.
            liveTimer ??= setTimeout(() => { liveTimer = undefined; this.post({ type: 'liveHtml', html: renderAnswer(((soFar.match(/```/g)?.length ?? 0) % 2 ? soFar + '\n```' : soFar)) }); }, 200);
          }
        },
        this.abort.signal);
      clearTimeout(liveTimer);
      this.abort = undefined;
      if (!r.ok) {
        log(`chat failed: HTTP ${r.status} ${r.error}${r.detail ? ' | ' + r.detail : ''} | why: ${r.why ? (r.why.length ? r.why.join('; ') : '(empty list)') : '(not sent by server)'}`);
        void vscode.window.showErrorMessage(`Mnueron Studio: ${r.error}`, 'Show log').then((c) => c && out.show());
        this.history.pop();
        this.post({ type: 'error', text: r.error + (r.why?.length ? ` Why: ${r.why.join('; ')}.` : ''), signIn: r.status === 401 });
        return;
      }
      log(`answer from ${r.data.model.provider}/${r.data.model.modelId}, ${r.data.context.used} notes, ${r.data.costMicros} micros`);
      if (r.data.conversation_id) this.conversationId = r.data.conversation_id;
      this.history.push({ role: 'assistant', content: r.data.text });
      const cost = r.data.costMicros / 1e6;
      const meta = `${r.data.model.provider}/${r.data.model.modelId} · $${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}${r.data.billing === 'byok' ? ' on your OpenAI account' : ''} · ${r.data.context.used} notes`;
      this.post({ type: 'assistant', html: renderAnswer(r.data.text), text: r.data.text, meta, notes: (r.data.notes ?? []).slice(0, 20) });
      // Multi-file changes: offer a review, never apply on their own.
      const parsed = parseChanges(r.data.text);
      this.pending = parsed.changes;
      if (parsed.changes.length || parsed.rejected.length) {
        this.post({ type: 'changes', files: parsed.changes.map((c) => c.path), rejected: parsed.rejected });
        log(`answer proposes ${parsed.changes.length} file change(s)${parsed.rejected.length ? `; ignored ${parsed.rejected.map((x) => `${x.path} (${x.reason})`).join(', ')}` : ''}`);
      }
    } catch (e) {
      log(`chat error: ${(e as Error).message}`);
      this.history.pop();
      this.post({ type: 'error', text: `Studio failed: ${(e as Error).message}` });
      void vscode.window.showErrorMessage(`Mnueron Studio: ${(e as Error).message}`);
    } finally {
      done?.();
      this.busy = false;
      this.post({ type: 'busy', on: false });
    }
  }

  private html(): string {
    return panelHtml({ nonce: randomUUID().replace(/-/g, ''), mode: this.mode(), modes: MODES });
  }
}

const PROPOSED_SCHEME = 'mnueron-proposed';
const proposals = new Map<string, string>();

async function insertAtCursor(code: string, ed = vscode.window.activeTextEditor): Promise<void> {
  if (!ed) { await vscode.env.clipboard.writeText(code); void vscode.window.showInformationMessage('mnueron: no open editor, so the code was copied instead.'); return; }
  await ed.edit((b) => (ed.selection.isEmpty ? b.insert(ed.selection.active, code) : b.replace(ed.selection, code)));
}

/** Status bar model picker + commands. Call from activate(). */
export function registerStudio(context: vscode.ExtensionContext): StudioViewProvider {
  const provider = new StudioViewProvider(context);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider(StudioViewProvider.viewType, provider, { webviewOptions: { retainContextWhenHidden: true } }));
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(PROPOSED_SCHEME, { provideTextDocumentContent: (u) => proposals.get(u.query) ?? '' }));

  const needsSelection = (): boolean => {
    const ed = provider.editor();
    if (ed && !ed.selection.isEmpty) return true;
    void vscode.window.showWarningMessage('mnueron: select some code first.');
    return false;
  };
  const action = (prompt: string, mode: ModeId) => async () => {
    if (!needsSelection()) return;
    provider.openPanel();
    // The selection is the subject; the mode adds related workspace code and its instructions.
    await provider.send(prompt, true, { mode });
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('mnueron.studio.open', () => provider.openPanel()),
    vscode.commands.registerCommand('mnueron.studio.explain', action('Explain what this code does, step by step, and point out anything risky or wrong.', 'ask')),
    vscode.commands.registerCommand('mnueron.studio.fix', action('Find and fix bugs in this code. Explain each fix briefly, then give the full corrected code in one code block that can replace the selection.', 'debug')),
    vscode.commands.registerCommand('mnueron.studio.tests', action("Write unit tests for this code. Match the project's existing test style if you know it, and say which file they should go in.", 'test')),
    vscode.commands.registerCommand('mnueron.studio.ask', async () => {
      const ed = provider.editor();
      const q = await vscode.window.showInputBox({ prompt: ed && !ed.selection.isEmpty ? 'Ask Studio about the selected code' : 'Ask Studio', placeHolder: 'e.g. how should this handle a missing org?' });
      if (!q) return;
      provider.openPanel();
      await provider.send(q, !!ed && !ed.selection.isEmpty);
    }),
  );

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  item.command = 'mnueron.studio.pickModel';
  const paint = () => { item.text = `$(sparkle) Studio: ${context.globalState.get<string>(MODEL_KEY) || 'Auto'}`; item.tooltip = 'Mnueron Studio model (click to change)'; };
  paint();
  const showIfHosted = () => (cfg().mode === 'hosted' ? item.show() : item.hide());
  showIfHosted();
  context.subscriptions.push(item, vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('mnueron')) return;
    showIfHosted();
    // Switching project starts a new chat, so answers don't mix projects.
    if (e.affectsConfiguration('mnueron.activeNamespace')) { provider.reset(); provider.refreshStatus(); }
  }));

  context.subscriptions.push(
    vscode.commands.registerCommand('mnueron.studio.pickModel', async () => {
      const r = await api<{ mode: string; autoRouting: boolean; models: { provider: string; modelId: string; tier: string; priceInPerMTok: number; priceOutPerMTok: number }[] }>('/api/studio/models');
      if (!r.ok) { void vscode.window.showErrorMessage(`mnueron: ${r.error}`); return; }
      const items: (vscode.QuickPickItem & { value: string })[] = [
        ...(r.data.autoRouting ? [{ label: 'Auto', description: 'Studio picks a model for each request', value: '' }] : []),
        ...r.data.models.map((m) => ({ label: m.modelId, description: `${m.provider} · ${m.tier}`, detail: `$${m.priceInPerMTok} in / $${m.priceOutPerMTok} out per 1M tokens${r.data.mode === 'own_key' ? ' (billed to your OpenAI account)' : ''}`, value: m.modelId })),
      ];
      if (items.length === 0) { void vscode.window.showWarningMessage('mnueron: no Studio models are available for your workspace yet.'); return; }
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Model for Mnueron Studio' });
      if (!pick) return;
      await context.globalState.update(MODEL_KEY, pick.value);
      paint();
      provider.refreshStatus();
    }),
    vscode.commands.registerCommand('mnueron.studio.newChat', () => provider.reset()),
    vscode.commands.registerCommand('mnueron.studio.image', () => provider.startMode('image')),
    vscode.commands.registerCommand('mnueron.studio.investigate', () => provider.startMode('investigate')),
    vscode.commands.registerCommand('mnueron.studio.cowork', () => provider.startMode('cowork')),
    vscode.commands.registerCommand('mnueron.studio.undoChanges', () => provider.undoChanges()),
    vscode.commands.registerCommand('mnueron.studio.showLog', () => out.show()),
    vscode.commands.registerCommand('mnueron.studio.runTests', () => runProjectTests(provider)),
    vscode.commands.registerCommand('mnueron.studio.openChat', async () => {
      const r = await api<{ available: boolean; conversations: { id: string; title: string; client: string; updatedAt: string; messageCount: number }[] }>('/api/studio/conversations?limit=50');
      if (!r.ok) { void vscode.window.showErrorMessage(`mnueron: ${r.error}`); return; }
      if (!r.data.available) { void vscode.window.showInformationMessage("mnueron: saved Studio chats aren't switched on yet on your server (migration 100)."); return; }
      if (r.data.conversations.length === 0) { void vscode.window.showInformationMessage('mnueron: no saved Studio chats yet.'); return; }
      const pick = await vscode.window.showQuickPick(r.data.conversations.map((c) => ({
        label: c.title, description: `${c.client === 'vscode' ? 'VS Code' : c.client === 'web' ? 'web' : c.client} · ${c.messageCount} messages`,
        detail: new Date(c.updatedAt).toLocaleString(), id: c.id,
      })), { placeHolder: 'Open a saved Studio chat', matchOnDescription: true });
      if (pick) await provider.loadConversation(pick.id);
    }),
    vscode.commands.registerCommand('mnueron.studio.usage', async () => {
      const r = await api<{ period: { end: string }; totals: { spentMicros: number; budgetMicros: number; usedPct: number; byokRequests?: number; byokCostMicros?: number } }>('/api/studio/usage');
      if (!r.ok) { void vscode.window.showErrorMessage(`mnueron: ${r.error}`); return; }
      const t = r.data.totals;
      const usd = (m: number) => `$${(m / 1e6).toFixed(m && m < 10_000 ? 4 : 2)}`;
      const own = t.byokRequests ? ` · ${t.byokRequests} on your own key (${usd(t.byokCostMicros ?? 0)}, billed by OpenAI)` : '';
      const choice = await vscode.window.showInformationMessage(`Studio this period: ${usd(t.spentMicros)} of ${usd(t.budgetMicros)} (${t.usedPct}%) until ${r.data.period.end}${own}.`, 'Open report');
      if (choice) void vscode.env.openExternal(vscode.Uri.parse(`${cfg().hostedUrl}/dashboard/studio#usage`));
    }),
  );
  return provider;
}

const testOut = vscode.window.createOutputChannel('Mnueron Tests');

/**
 * Run the project's tests after the developer confirms the exact command,
 * then offer to send the failures to Studio's Debug mode. Never runs without
 * a yes, and only in trusted workspaces.
 */
async function runProjectTests(provider: StudioViewProvider): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) { void vscode.window.showWarningMessage('mnueron: open a project folder first.'); return; }
  if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('mnueron: trust this workspace before running its tests.'); return; }
  const files: Record<string, string | undefined> = {};
  for (const name of DETECT_FILES) {
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, name));
      files[name] = name === 'package.json' || name === 'pyproject.toml' ? new TextDecoder().decode(bytes) : '';
    } catch { /* not there */ }
  }
  const found = detectTestCommand(files);
  let command = found?.command;
  if (!command) {
    command = await vscode.window.showInputBox({ prompt: `No test command found in ${folder.name}. Which command runs its tests?`, placeHolder: 'e.g. npm test' });
    if (!command) return;
  }
  const choice = await vscode.window.showWarningMessage(`Run "${command}" in ${folder.name}?`, { modal: true, detail: 'It runs on this computer with your permissions, in the project folder.' }, 'Run', 'Edit command');
  if (choice === 'Edit command') {
    command = await vscode.window.showInputBox({ prompt: 'Command to run the tests', value: command });
    if (!command) return;
  } else if (choice !== 'Run') return;

  testOut.clear();
  testOut.show(true);
  testOut.appendLine(`$ ${command}   (in ${folder.uri.fsPath})`);
  const ac = new AbortController();
  const run = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Running ${command}…`, cancellable: true },
    (_p, token) => { token.onCancellationRequested(() => ac.abort()); return runTests(command!, folder.uri.fsPath, { onOutput: (c) => testOut.append(c), signal: ac.signal }); },
  );
  const secs = (run.ms / 1000).toFixed(1);
  testOut.appendLine(`\n[exit ${run.exitCode ?? 'killed'}${run.timedOut ? ', timed out' : ''} after ${secs}s]`);
  log(`tests: "${command}" exit ${run.exitCode} in ${secs}s`);
  if (run.exitCode === 0) { void vscode.window.showInformationMessage(`mnueron: tests passed (${secs}s).`); return; }
  const summary = failureSummary(run.output);
  const pick = await vscode.window.showErrorMessage(`mnueron: tests failed${run.timedOut ? ' (timed out)' : ''}. Ask Studio to find the cause?`, 'Ask Studio to fix', 'Show output');
  if (pick === 'Show output') { testOut.show(); return; }
  if (pick !== 'Ask Studio to fix') return;
  provider.openPanel();
  await provider.send(`These tests failed when I ran \`${command}\`. Find the root cause and fix it; keep the fix small.\n\nTest output (failures):\n\`\`\`text\n${summary}\n\`\`\``, false, { mode: 'debug' });
}
