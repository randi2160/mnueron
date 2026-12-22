/**
 * API token storage for the hosted mode.
 *
 * The token lives in VS Code's SecretStorage (the OS keychain), never in
 * settings.json, which Settings Sync can copy to other machines and which
 * is easy to commit by accident inside a workspace's .vscode folder.
 *
 * Versions up to 0.1.10 read `mnueron.apiToken` from settings. On first run
 * this version moves any such token into SecretStorage and removes it from
 * every settings scope (user, workspace, folder).
 */
import * as vscode from 'vscode';

const SECRET_KEY = 'mnueron.apiToken';
let cached = '';
const changed = new vscode.EventEmitter<void>();
/** Fires when the token is set, replaced or removed. */
export const onDidChangeToken = changed.event;

export function getToken(): string {
  return cached;
}

export async function initAuth(context: vscode.ExtensionContext): Promise<void> {
  cached = (await context.secrets.get(SECRET_KEY)) ?? '';
  await migrateFromSettings(context);
  context.subscriptions.push(
    context.secrets.onDidChange(async (e) => {
      if (e.key !== SECRET_KEY) return;
      cached = (await context.secrets.get(SECRET_KEY)) ?? '';
      changed.fire();
    }),
    changed,
  );
}

async function migrateFromSettings(context: vscode.ExtensionContext): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('mnueron');
  const info = cfg.inspect<string>('apiToken');
  if (!info) return;
  const found = [info.workspaceFolderValue, info.workspaceValue, info.globalValue].find((v) => typeof v === 'string' && v.trim());
  if (!found && !info.workspaceFolderValue && !info.workspaceValue && !info.globalValue) return;
  if (found && !cached) {
    await context.secrets.store(SECRET_KEY, found.trim());
    cached = found.trim();
  }
  const targets: [unknown, vscode.ConfigurationTarget][] = [
    [info.globalValue, vscode.ConfigurationTarget.Global],
    [info.workspaceValue, vscode.ConfigurationTarget.Workspace],
    [info.workspaceFolderValue, vscode.ConfigurationTarget.WorkspaceFolder],
  ];
  for (const [value, target] of targets) {
    if (value === undefined) continue;
    try {
      await cfg.update('apiToken', undefined, target);
    } catch {
      // A folder-level value can't be cleared without a folder open; leave it.
    }
  }
  if (found) {
    void vscode.window.showInformationMessage(
      'mnueron: your API token was moved from settings.json into VS Code\'s secure storage. If your settings sync elsewhere, consider issuing a new token.',
    );
  }
}

/** Command: ask for a token, check it against the server, then save it. */
export async function cmdSignIn(context: vscode.ExtensionContext, hostedUrl: string): Promise<void> {
  const token = await vscode.window.showInputBox({
    title: 'mnueron: sign in',
    prompt: `Paste an API token from ${hostedUrl.replace(/\/$/, '')}/account-settings/api-tokens`,
    placeHolder: 'mnu_…',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim().startsWith('mnu_') ? undefined : 'Tokens start with mnu_'),
  });
  if (!token) return;
  const check = await verifyToken(hostedUrl, token.trim());
  if (!check.ok) {
    void vscode.window.showErrorMessage(`mnueron: ${check.error}`);
    return;
  }
  await context.secrets.store(SECRET_KEY, token.trim());
  cached = token.trim();
  changed.fire();
  void vscode.window.showInformationMessage(`mnueron: signed in${check.who ? ` as ${check.who}` : ''}.`);
}

export async function cmdSignOut(context: vscode.ExtensionContext): Promise<void> {
  await context.secrets.delete(SECRET_KEY);
  cached = '';
  changed.fire();
  void vscode.window.showInformationMessage('mnueron: signed out. The token is removed from this machine; revoke it on the website if it may be exposed.');
}

async function verifyToken(hostedUrl: string, token: string): Promise<{ ok: true; who?: string } | { ok: false; error: string }> {
  try {
    const r = await fetch(`${hostedUrl.replace(/\/$/, '')}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'that token was rejected. Check it or issue a new one.' };
    if (!r.ok) return { ok: false, error: `couldn't check the token (HTTP ${r.status}).` };
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const user = (j.user ?? j) as Record<string, unknown>;
    return { ok: true, who: typeof user.email === 'string' ? user.email : undefined };
  } catch (e) {
    return { ok: false, error: `couldn't reach ${hostedUrl}: ${(e as Error).message}` };
  }
}
