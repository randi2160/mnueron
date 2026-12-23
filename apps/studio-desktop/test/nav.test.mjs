// Navigation guard, deep links and window state (pure parts of the desktop app).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const nav = require('../dist/nav.js');
const ws = require('../dist/window-state.js');

test('only Mnueron pages stay in the window', () => {
  for (const u of ['https://www.mnueron.com/dashboard/studio', 'https://mnueron.com/login', 'https://www.mnueron.com/api/x?y=1'])
    assert.ok(nav.isAppUrl(u), u);
  for (const u of ['http://www.mnueron.com/x', 'https://www.mnueron.com.evil.io/', 'https://evil.io/?u=https://www.mnueron.com', 'https://user:pw@www.mnueron.com/', 'https://checkout.stripe.com/c/pay', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url'])
    assert.ok(!nav.isAppUrl(u), u);
});

test('only http(s) and mailto links go to the browser', () => {
  assert.ok(nav.isExternalOpenable('https://github.com/x'));
  assert.ok(nav.isExternalOpenable('mailto:a@b.c'));
  for (const u of ['file:///C:/Windows/system32/cmd.exe', 'javascript:alert(1)', 'ms-settings:privacy', 'vscode://x', ''])
    assert.ok(!nav.isExternalOpenable(u), u);
});

test('deep links open known pages only', () => {
  assert.equal(nav.deepLinkTarget('mnueron-studio://chat'), 'https://www.mnueron.com/dashboard/chat');
  assert.equal(nav.deepLinkTarget('mnueron-studio://studio'), 'https://www.mnueron.com/dashboard/studio');
  assert.equal(nav.deepLinkTarget('mnueron-studio://evil.io'), null);
  assert.equal(nav.deepLinkTarget('https://www.mnueron.com/x'), null);
  assert.equal(nav.appUrl('unknown'), 'https://www.mnueron.com/dashboard/studio');
});

test('window state: kept when visible, sizes clamped, off-screen positions dropped', () => {
  const displays = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  assert.deepEqual(ws.validState({ x: 100, y: 80, width: 1200, height: 800, maximized: true }, displays), { width: 1200, height: 800, maximized: true, x: 100, y: 80 });
  assert.deepEqual(ws.validState({ x: 5000, y: 80, width: 1200, height: 800 }, displays), { width: 1200, height: 800, maximized: false }, 'monitor unplugged');
  assert.equal(ws.validState({ width: 200, height: 99999 }, displays).width, 800);
  assert.equal(ws.validState({ width: 200, height: 99999 }, displays).height, 10000);
  assert.deepEqual(ws.validState('junk', displays), ws.DEFAULT_STATE);
});
