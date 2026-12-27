/**
 * VS Code Suggestion Sidebar — Phase 3 starter scaffold.
 *
 * Status: SCAFFOLD ONLY. Builds the pane, wires the typing-debounce
 * listener, calls /api/recall/assist, renders cards in a webview.
 * NOT YET POLISHED — needs: per-workspace project hints, "accept"
 * inserts at cursor, keyboard shortcuts, settings UI.
 *
 * The plumbing IS production-quality. The tasteful UX is one more
 * focused day of work.
 */

import * as vscode from "vscode";

import { getToken } from "./auth.js";

const HOSTED_BASE_URL =
  vscode.workspace.getConfiguration("mnueron").get<string>("hostedUrl") ??
  "https://mnueron.com";

const DEBOUNCE_MS = 2000;            // 2s typing pause before we trigger
const MIN_TEXT_LEN = 30;             // Don't bother below this
const CONTEXT_WINDOW_CHARS = 1200;   // How much surrounding text to send

export class MnueronSuggestionsProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "mnueron.suggestions";
  private view?: vscode.WebviewView;
  private debounceTimer?: NodeJS.Timeout;
  private lastQuery = "";

  constructor(private readonly context: vscode.ExtensionContext) {
    // Watch editor changes — fires on every keystroke. We debounce.
    vscode.workspace.onDidChangeTextDocument(
      (e) => this.onTextChange(e),
      null,
      context.subscriptions,
    );
    // Also when selection changes (user navigates to a different spot)
    vscode.window.onDidChangeTextEditorSelection(
      (e) => this.onSelectionChange(e),
      null,
      context.subscriptions,
    );
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.getInitialHtml();

    // Wire message handler: webview → extension
    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === "accept" || msg.type === "open" || msg.type === "ignore") {
        // Log outcome to mnueron
        await this.logOutcome(msg.outcomeId, msg.type === "ignore" ? "ignored" : msg.type === "accept" ? "accepted" : "opened", msg.actedOnId);
      }
      if (msg.type === "accept" && msg.content) {
        // Insert content at cursor
        const editor = vscode.window.activeTextEditor;
        if (editor) {
          editor.edit((b) => b.insert(editor.selection.active, msg.content));
        }
      }
    });
  }

  private onTextChange(_e: vscode.TextDocumentChangeEvent): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this.runAssist(), DEBOUNCE_MS);
  }

  private onSelectionChange(_e: vscode.TextEditorSelectionChangeEvent): void {
    // Trigger immediately when user moves cursor to a new spot
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this.runAssist(), 500);
  }

  /** Extract the window of context around the current cursor. */
  private getActiveContext(): string {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return "";
    const doc = editor.document;
    const cursor = editor.selection.active;
    // Take CONTEXT_WINDOW_CHARS / 2 chars before + after cursor
    const offset = doc.offsetAt(cursor);
    const start = Math.max(0, offset - CONTEXT_WINDOW_CHARS / 2);
    const end = Math.min(doc.getText().length, offset + CONTEXT_WINDOW_CHARS / 2);
    return doc.getText().slice(start, end);
  }

  /** Project name guess from the workspace folder. */
  private getCwd(): string | undefined {
    const folders = vscode.workspace.workspaceFolders;
    return folders?.[0]?.uri.fsPath;
  }

  private async runAssist(): Promise<void> {
    if (!this.view) return;
    const text = this.getActiveContext().trim();
    if (text.length < MIN_TEXT_LEN || text === this.lastQuery) return;
    this.lastQuery = text;
    this.view.webview.postMessage({ type: "loading" });

    try {
      const apiToken = getToken();
      if (!apiToken) {
        this.view.webview.postMessage({
          type: "error",
          message: "Run 'mnueron: Sign in' from the command palette to enable suggestions.",
        });
        return;
      }
      // Threshold lets the user override the server's default 0.75 floor
      // without going through the Phase 5 tuning UI. Sent as `threshold` in
      // the body; recall-assist accepts it. Default is 0.5 (set in package.json
      // configuration block).
      const threshold = vscode.workspace
        .getConfiguration("mnueron")
        .get<number>("suggestionThreshold");
      const resp = await fetch(`${HOSTED_BASE_URL}/api/recall/assist`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": `Bearer ${apiToken}`,
        },
        body: JSON.stringify({
          text,
          cwd: this.getCwd(),
          surface: "vscode",
          ...(typeof threshold === "number" ? { threshold } : {}),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const j = await resp.json();
      this.view.webview.postMessage({ type: "suggestions", result: j });
    } catch (e) {
      this.view.webview.postMessage({
        type: "error",
        message: e instanceof Error ? e.message : "Couldn't fetch suggestions.",
      });
    }
  }

  private async logOutcome(outcomeId: string, action: string, actedOnId?: string): Promise<void> {
    const apiToken = getToken();
    if (!apiToken || !outcomeId) return;
    try {
      await fetch(`${HOSTED_BASE_URL}/api/recall/suggestion-outcome`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": `Bearer ${apiToken}`,
        },
        body: JSON.stringify({ outcome_id: outcomeId, action, acted_on_id: actedOnId }),
      });
    } catch {
      // Logging is best-effort — don't surface telemetry errors to the user.
    }
  }

  private getInitialHtml(): string {
    return /* html */ `
<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8" />
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 12px; font-size: 12px; }
  h2 { font-size: 13px; margin: 0 0 8px; }
  .card { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 8px; margin-bottom: 8px; background: var(--vscode-editor-background); }
  .meta { color: var(--vscode-descriptionForeground); font-size: 10px; margin-bottom: 4px; }
  .content { font-size: 12px; line-height: 1.5; margin-bottom: 6px; }
  .actions { display: flex; gap: 4px; }
  button { font-size: 11px; padding: 3px 8px; border: 1px solid var(--vscode-button-border); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; border-radius: 3px; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .conf-high { color: var(--vscode-charts-green); }
  .conf-medium { color: var(--vscode-charts-orange); }
  .conf-low { color: var(--vscode-descriptionForeground); }
  .empty { padding: 20px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 11px; }
  .loading { padding: 20px; text-align: center; color: var(--vscode-progressBar-background); font-size: 11px; }
</style></head>
<body>
  <h2>📚 mnueron suggestions</h2>
  <div id="root"><div class="empty">Start typing — suggestions will appear after a 2s pause.</div></div>
  <script>
    const vscode = acquireVsCodeApi();
    const root = document.getElementById('root');
    let lastOutcomeId = null;

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'loading') {
        root.innerHTML = '<div class="loading">Searching mnueron…</div>';
      } else if (msg.type === 'error') {
        const error = field('empty', '⚠ ' + msg.message);
        error.style.color = 'var(--vscode-errorForeground)';
        root.replaceChildren(error);
      } else if (msg.type === 'suggestions') {
        lastOutcomeId = msg.result.outcome_id;
        const { intent, suggestions, runbookDetection, entities } = msg.result;
        if (!suggestions || suggestions.length === 0) {
          root.replaceChildren(field('empty', 'No matches above 0.75 confidence for ' + intent.kind + '.'));
          return;
        }
        const meta = field('meta', 'Intent: ');
        const kind = document.createElement('b');
        kind.textContent = intent.kind;
        meta.append(kind, ' · ' + (intent.confidence * 100).toFixed(0) + '%',
          entities?.project ? ' · project:' + entities.project : '');
        root.replaceChildren(meta, ...suggestions.map(renderCard));
        // Bind actions
        document.querySelectorAll('[data-act]').forEach(btn => {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-id');
            const act = btn.getAttribute('data-act');
            const content = btn.getAttribute('data-content');
            vscode.postMessage({ type: act, outcomeId: lastOutcomeId, actedOnId: id, content });
            btn.closest('.card').remove();
          });
        });
      }
    });

    function renderCard(s) {
      const confClass = s.confidence >= 0.85 ? 'conf-high' : s.confidence >= 0.7 ? 'conf-medium' : 'conf-low';
      const card = field('card');
      const meta = field('meta', s.kind + ' · ');
      const score = document.createElement('span');
      score.className = confClass;
      score.textContent = (s.confidence * 100).toFixed(0) + '%';
      meta.append(score, s.namespace ? ' · ' + s.namespace : '');
      const actions = field('actions');
      for (const [act, label] of [['accept','Insert at cursor'], ['open','Open'], ['ignore','Dismiss']]) {
        const button = document.createElement('button');
        button.textContent = label;
        button.dataset.act = act;
        button.dataset.id = s.id;
        if (act === 'accept') {
          button.className = 'primary';
          button.dataset.content = s.content;
        }
        actions.append(button);
      }
      card.append(meta, field('content', s.content), actions);
      return card;
    }
    function field(cls, value = '') {
      const div = document.createElement('div');
      div.className = cls;
      div.textContent = value;
      return div;
    }
  </script>
</body></html>`;
  }
}

/**
 * Activate this provider from extension.ts:
 *
 *   const provider = new MnueronSuggestionsProvider(context);
 *   context.subscriptions.push(
 *     vscode.window.registerWebviewViewProvider(
 *       MnueronSuggestionsProvider.viewType,
 *       provider,
 *     ),
 *   );
 *
 * And add to package.json contributes.views:
 *   "mnueron": [{ "type": "webview", "id": "mnueron.suggestions", "name": "Suggestions" }]
 */
