/** Co-work wired to Electron: who may call it, the folder dialog and the approval windows. */
import { app, BrowserWindow, dialog, ipcMain, session, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';

import { cleanRequest, Cowork, type ReviewFile } from './cowork';
import { APP_ORIGIN, isStudioPage } from './nav';
import type { AgentReply } from './runtime/agent';

let localView: { win: BrowserWindow; view: string; data: unknown } | null = null;

/** Show one of the app's own windows and wait for the answer. Closing it is a no. */
function ask(parent: BrowserWindow, view: 'approve' | 'review', data: unknown, size: { width: number; height: number }): Promise<unknown> {
  if (localView) return Promise.resolve(null);
  return new Promise((resolve) => {
    const w = new BrowserWindow({ ...size, parent, modal: true, show: false, minimizable: false, autoHideMenuBar: true, title: 'Mnueron Studio', webPreferences: { preload: join(__dirname, 'preload-local.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
    localView = { win: w, view, data };
    let answer: unknown = null;
    const onDone = (e: Electron.IpcMainEvent, r: unknown) => { if (e.sender === w.webContents) { answer = r; w.close(); } };
    ipcMain.on('local:done', onDone);
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.once('ready-to-show', () => w.show());
    w.on('closed', () => { ipcMain.removeListener('local:done', onDone); localView = null; resolve(answer); });
    void w.loadFile(join(__dirname, 'local', 'local.html'));
  });
}

export function setupCowork(mainWindow: () => BrowserWindow | null): Cowork {
  const cowork = new Cowork({
    backupDir: join(app.getPath('userData'), 'undo'),
    onActivity: (text, costMicros) => { const w = mainWindow(); if (w && isStudioPage(w.webContents.getURL())) w.webContents.send('cowork:activity', { text, costMicros }); },
    // The app calls Mnueron itself with the signed-in session; the page never sees the transcript or the files.
    async step(body, signal) {
      let r: Response;
      try { r = await session.defaultSession.fetch(`${APP_ORIGIN}/api/studio/agent`, { method: 'POST', credentials: 'include', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
      catch (e) { return signal.aborted ? { ok: false, status: 499, error: 'Stopped.' } : { ok: false, status: 0, error: `Couldn't reach Mnueron: ${(e as Error).message}` }; }
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) return { ok: false, status: r.status, error: r.status === 401 ? 'Sign in to Mnueron again.' : typeof j.error === 'string' ? j.error : `Request failed (${r.status}).`, detail: `reason=${j.reason ?? ''}` };
      return { ok: true, data: j as unknown as AgentReply };
    },
    async approveCommand(folder, command) {
      const w = mainWindow();
      const a = w && (await ask(w, 'approve', { folder, command }, { width: 620, height: 400 }));
      return typeof a === 'string' && a.trim() && a.length <= 500 && !/[\r\n]/.test(a) ? a.trim() : null;
    },
    async review(folder, files: ReviewFile[]) {
      const w = mainWindow();
      const a = w && (await ask(w, 'review', { folder, files }, { width: 980, height: 720 }));
      return Array.isArray(a) ? files.map((f) => f.path).filter((p) => a.includes(p)) : null;
    },
  });

  // Only the Studio page, in the main window's top frame.
  const allowed = (e: IpcMainInvokeEvent) => { const w = mainWindow(); return !!w && e.sender === w.webContents && !!e.senderFrame && e.senderFrame === w.webContents.mainFrame && isStudioPage(e.senderFrame.url); };
  const handle = (name: string, f: (arg: unknown) => unknown) => ipcMain.handle(`cowork:${name}`, (e, arg) => { if (!allowed(e)) throw new Error('Not allowed from this page.'); return f(arg); });
  handle('state', () => cowork.state());
  handle('stop', () => cowork.stop());
  handle('undo', () => cowork.undo());
  handle('review', () => cowork.review());
  handle('run', (raw) => { const r = cleanRequest(raw); return r ? cowork.run(r) : { ok: false, error: 'That task could not be read.', costMicros: 0, filesRead: 0, masked: 0, changes: [] }; });
  handle('chooseFolder', async () => {
    const w = mainWindow();
    if (!w || cowork.busy) return cowork.state();
    const r = await dialog.showOpenDialog(w, { title: 'Choose the project folder Studio may read', buttonLabel: 'Use this folder', properties: ['openDirectory'] });
    if (!r.canceled && r.filePaths[0]) await cowork.open(r.filePaths[0]);
    return cowork.state();
  });
  ipcMain.handle('local:get', (e) => (localView && e.sender === localView.win.webContents ? { view: localView.view, data: localView.data } : null));
  return cowork;
}
