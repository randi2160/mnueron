/**
 * Mnueron Studio desktop (Electron). A focused window for Studio on
 * mnueron.com: the same account, allowance and saved chats as the web and
 * VS Code. Security: context isolation, sandbox, no Node in the page, a
 * co-work only through the app's own approval windows (cowork-main.ts), a
 * navigation guard (only Mnueron's pages in the window; other links go to the
 * browser), no permission prompts granted except the clipboard, and a single
 * instance. Auto-update runs only in packaged builds with a publish feed.
 */
import { app, BrowserWindow, Menu, screen, session, shell, type MenuItemConstructorOptions } from 'electron';
import { join } from 'node:path';

import { setupCowork } from './cowork-main';
import type { Cowork } from './cowork';
import { APP_ORIGIN, appUrl, deepLinkTarget, isAppUrl, isExternalOpenable, isStudioPage } from './nav';
import { loadState, saveState } from './window-state';

let win: BrowserWindow | null = null;
let cowork: Cowork | null = null;
const stateFile = () => join(app.getPath('userData'), 'window-state.json');

function openExternal(url: string): void {
  if (isExternalOpenable(url)) void shell.openExternal(url);
}

function go(url: string): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  void win.loadURL(url);
}

function createWindow(start = appUrl('studio')): void {
  const displays = screen.getAllDisplays().map((d) => d.workArea);
  const st = loadState(stateFile(), displays);
  win = new BrowserWindow({
    ...st,
    minWidth: 800,
    minHeight: 560,
    title: 'Mnueron Studio',
    icon: join(__dirname, '..', 'build', 'icon.png'),
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
    },
  });
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => win?.show());

  // Only Mnueron's pages in the window; everything else goes to the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) { go(url); return { action: 'deny' }; }
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('mnueron-studio:')) { e.preventDefault(); const t = deepLinkTarget(url); if (t) go(t); return; }
    if (!isAppUrl(url)) { e.preventDefault(); openExternal(url); }
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (!isAppUrl(url)) { e.preventDefault(); openExternal(url); }
  });
  // No internet (or the site is down): a local page with Try again.
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (isMain && code !== -3 /* aborted */ && isAppUrl(url)) void win?.loadFile(join(__dirname, 'offline.html'));
  });

  const remember = () => {
    if (!win || win.isMinimized()) return;
    const b = win.getNormalBounds();
    saveState(stateFile(), { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() });
  };
  win.on('resize', remember);
  win.on('move', remember);
  win.on('close', remember);
  // Leaving Studio ends a running task: nobody would be watching it.
  win.webContents.on('did-navigate', () => cowork?.stop());
  win.webContents.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain && !isStudioPage(url)) cowork?.stop(); });
  win.on('closed', () => { cowork?.stop(); win = null; });

  // Release check only (MNUERON_SMOKE=1): report what the page sees, then quit.
  if (process.env.MNUERON_SMOKE === '1') {
    win.webContents.once('did-finish-load', async () => {
      const seen = await win!.webContents.executeJavaScript('JSON.stringify({ title: document.title, desktop: window.mnueronDesktop, node: typeof require, proc: typeof process })');
      console.log(`SMOKE ${seen} url=${win!.webContents.getURL()}`);
      app.quit();
    });
  }

  void win.loadURL(start);
}

function buildMenu(): void {
  const nav = (label: string, page: string, accelerator: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => go(appUrl(page)) });
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: 'File', submenu: [nav('Studio', 'studio', 'CmdOrCtrl+1'), nav('Chat', 'chat', 'CmdOrCtrl+2'), nav('Memories', 'memories', 'CmdOrCtrl+3'), nav('Meet', 'meet', 'CmdOrCtrl+4'), { type: 'separator' }, nav('Usage', 'usage', 'CmdOrCtrl+U'), nav('Settings', 'settings', 'CmdOrCtrl+,'), { type: 'separator' }, process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])] },
    { label: 'Navigate', submenu: [{ label: 'Back', accelerator: 'Alt+Left', click: () => win?.webContents.navigationHistory.goBack() }, { label: 'Forward', accelerator: 'Alt+Right', click: () => win?.webContents.navigationHistory.goForward() }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Mnueron docs', click: () => openExternal(`${APP_ORIGIN}/docs`) }, { label: 'Get the VS Code extension', click: () => openExternal('https://marketplace.visualstudio.com/items?itemName=mnueron.mnueron-vscode') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// One window: a second launch (or a mnueron-studio:// link) focuses this one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const link = argv.find((a) => a.startsWith('mnueron-studio:'));
    const target = link ? deepLinkTarget(link) : null;
    if (win) { if (target) go(target); else { win.show(); win.focus(); } }
  });
  app.on('open-url', (e, url) => { e.preventDefault(); const t = deepLinkTarget(url); if (t) go(t); });
  if (!app.isDefaultProtocolClient('mnueron-studio')) app.setAsDefaultProtocolClient('mnueron-studio');

  app.whenReady().then(() => {
    // The page asks for nothing beyond the clipboard; deny camera, mic, location, notifications by default.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
    buildMenu();
    cowork = setupCowork(() => win);
    const link = process.argv.find((a) => a.startsWith('mnueron-studio:'));
    createWindow((link && deepLinkTarget(link)) || appUrl('studio'));
    // Updates: only packaged builds, and only once a publish feed is configured (founder approval).
    if (app.isPackaged && process.env.MNUERON_DISABLE_UPDATES !== '1') {
      import('electron-updater').then(({ autoUpdater }) => autoUpdater.checkForUpdatesAndNotify()).catch(() => { /* no feed yet */ });
    }
    app.on('activate', () => { if (!win) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  // Never let the page create extra webviews.
  app.on('web-contents-created', (_e, contents) => contents.on('will-attach-webview', (ev) => ev.preventDefault()));
}
