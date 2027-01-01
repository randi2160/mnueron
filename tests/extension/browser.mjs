#!/usr/bin/env node
// Loads the built extension in real browsers and uses it: options page, saving
// a chat, saving again, search, and putting a memory in the prompt.
//
//   node tests/extension/browser.mjs            every browser found here
//   node tests/extension/browser.mjs edge       only Edge; fails if there is none
//
// claude.ai is a made-up page served by this test: nothing real is contacted.
// The backend is the real local Mnueron server with an empty database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from '../../scripts/extension.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const win = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
const PLACES = {
  chrome: [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ...win.map((d) => join(d, 'Google/Chrome/Application/chrome.exe'))],
  edge: [process.env.EDGE_PATH, '/usr/bin/microsoft-edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', ...win.map((d) => join(d, 'Microsoft/Edge/Application/msedge.exe'))],
};
const PORT = 3122; // the extension's default address for local Mnueron
const CHAT = '11111111-2222-3333-4444-555555555555';
const shots = process.env.SCREENSHOTS;

const only = process.argv[2];
if (only && !PLACES[only]) { console.error('Use: chrome or edge'); process.exit(2); }
const found = Object.entries(PLACES).filter(([n]) => !only || n === only).map(([n, p]) => [n, p.filter(Boolean).find(existsSync)]);
if (!existsSync(join(ROOT, 'dist/cli.js'))) { console.error('Run "npm run build" first.'); process.exit(2); }

const home = mkdtempSync(join(tmpdir(), 'mnueron-ext-'));
let failed = false;
const server = spawn(process.execPath, [join(ROOT, 'dist/cli.js'), 'dashboard', '--port', String(PORT), '--no-open'], {
  env: { ...process.env, HOME: home, USERPROFILE: home, MNUERON_DB_PATH: join(home, 'test.db'), MNUERON_API_URL: '', MNUERON_API_TOKEN: '', MNUERON_API_KEY: '' }, stdio: 'pipe',
});
let serverLog = '';
for (const s of [server.stdout, server.stderr]) s.on('data', (d) => { serverLog += d; });

const api = async (path) => (await fetch(`http://localhost:${PORT}${path}`)).json();
const until = async (what, f, ms = 15_000) => {
  for (const end = Date.now() + ms; ;) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited too long: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

/** A stand-in for claude.ai: a page with a prompt box, and the two requests the extension makes. */
function claude(req, texts) {
  const u = new URL(req.url());
  if (u.hostname !== 'claude.ai') return u.hostname === 'localhost' || u.protocol.startsWith('chrome') ? req.continue() : req.abort();
  const json = (v) => req.respond({ contentType: 'application/json', body: JSON.stringify(v) });
  if (u.pathname === '/api/organizations') return json([{ uuid: 'org-1' }]);
  if (u.pathname.endsWith(`/chat_conversations/${CHAT}`)) {
    return json({ name: 'Made-up chat', chat_messages: texts.map((text, i) => ({ sender: i % 2 ? 'assistant' : 'human', content: [{ type: 'text', text }] })) });
  }
  return req.respond({ contentType: 'text/html', body: '<title>Made-up chat</title><main>A chat</main><div class="ProseMirror" contenteditable="true" style="width:400px;height:60px"></div>' });
}

async function run(name, executablePath) {
  const { dir, version } = build(name);
  const browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true, userDataDir: mkdtempSync(join(home, 'profile-')),
    args: ['--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], defaultViewport: { width: 1280, height: 800 },
  });
  const step = async (what, f) => { const t = Date.now(); const r = await f(); console.log(`  ok  ${what} (${Date.now() - t} ms)`); return r; };
  try {
    console.log(`${name}: ${await browser.version()}, extension ${version}`);
    const id = await step('the extension loads', async () => { const x = await browser.installExtension(dir); return x.id ?? x; });
    await step('the service worker starts', () => browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes(id)));
    const errors = [];
    const open = async (page) => {
      const p = await browser.newPage();
      p.on('pageerror', (e) => errors.push(`${page}: ${e.message}`));
      await p.goto(`chrome-extension://${id}/${page}`);
      return p;
    };

    const options = await open('options.html');
    await step('the options page connects to local Mnueron', () => until('connected', () => options.$eval('#connection-text', (e) => /Connected/.test(e.textContent))));
    await step('the shortcuts are the real ones', async () => {
      await options.click('[data-page="shortcuts"]');
      await until('shortcuts', () => options.$eval('[data-command="capture-chat"]', (e) => e.textContent !== '…'));
    });
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await options.click('[data-page="general"]').catch(() => {});
      await options.screenshot({ path: join(shots, `${name}-options.png`) });
    }

    const texts = ['What did we pick for the made-up project?', `We picked Postgres (${name}).`];
    const chat = await browser.newPage();
    await chat.setRequestInterception(true);
    chat.on('request', (r) => claude(r, texts));
    await chat.goto(`https://claude.ai/chat/${CHAT}-${name}`.replace(`-${name}`, ''));
    await step('the Save button is on the chat page', () => until('button', () => chat.$('#mnueron-floating-host')));
    await chat.bringToFront();
    const send = (page, msg) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg);
    const popup = await open('popup.html');
    await chat.bringToFront();
    // A real click on the floating Save button, bottom right. Its insides are closed to the page, and to this test.
    const click = () => chat.mouse.click(1280 - 24 - 60, 800 - 24 - 18);
    const memories = (n) => until(`${n} saved`, async () => { const m = await api('/api/memories?namespace=web-claude&limit=10'); return m.length >= before + n && m; });
    const before = (await api('/api/memories?namespace=web-claude&limit=10')).length;
    await step('a click on Save saves the chat', async () => {
      await click();
      const [m] = await memories(1);
      assert.match(m.content, /made-up project\?[\s\S]*We picked Postgres/);
    });
    await step('saving again sends only what is new', async () => {
      await new Promise((r) => setTimeout(r, 2000)); // the button rests for a moment after a save
      texts.push('And the cache?', 'Redis.');
      await click();
      const added = (await memories(2)).find((m) => m.content.includes('Redis.'));
      assert.doesNotMatch(added.content, /We picked Postgres/);
    });
    await step('search from the popup finds it', async () => {
      const r = await send(popup, { type: 'mnueron:recall_unified', q: 'Postgres' });
      assert.ok(r.result.memories.length > 0, r.error);
    });
    await step('a memory goes into the prompt', async () => {
      const r = await send(popup, { type: 'mnueron:inject_prompt', text: 'Remembered text' });
      assert.equal(r.ok, true, r.error);
      assert.match(await chat.$eval('.ProseMirror', (e) => e.textContent), /Remembered text/);
    });
    await step('the token stays in local storage', async () => {
      await send(options, { type: 'mnueron:set_settings', patch: { hosted_token: 'mnu_synthetic' } });
      const s = await options.evaluate(async () => [await chrome.storage.sync.get(null), await chrome.storage.local.get('hosted_token')]);
      assert.equal(JSON.stringify(s[0]).includes('mnu_synthetic'), false);
      assert.equal(s[1].hosted_token, 'mnu_synthetic');
    });
    assert.deepEqual(errors, [], 'errors in the extension pages');
  } finally { await browser.close(); }
}

try {
  await until('local Mnueron', () => api('/api/health').then((r) => r.ok));
  for (const [name, path] of found) {
    if (!path) { console.log(`${name}: NOT TESTED, it is not installed here`); if (only) failed = true; continue; }
    try { await run(name, path); } catch (e) { failed = true; console.error(`  FAILED ${e.stack ?? e}`); }
  }
} catch (e) { failed = true; console.error(e.message, serverLog.slice(-800)); }
server.kill();
await new Promise((r) => { server.once('exit', r); setTimeout(r, 3000); });
try { rmSync(home, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Windows can hold on to a file */ }
process.exit(failed ? 1 : 0);
